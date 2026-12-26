/**
 * The live-update procedures the api serves, opened over HTTP on either door, and the updates
 * that flow while one is open. Spec: specs/security/live-update-access.feature.
 */
import { AuthzApi } from "@langwatch/authz-contract";
import { IdentityApi } from "@langwatch/identity-contract";
import { PresenceApi, type PresenceProjectEvent } from "@langwatch/presence-contract";
import type { RedisConnection } from "@langwatch/redis-client";
import { nowInstant } from "@langwatch/time";
import { UPGRADE_READ_HINT_SCOPE, upgradeReadHintMessage } from "@langwatch/upgrade/runner";
import { vi } from "vitest";
import { z } from "zod";

import { processModules } from "../process-modules.generated.ts";
import type { LiveApi, LiveSession } from "./api-live.fixture.ts";

/** The two addresses one subscription is served at, and how a path is spelled on each. */
export const LIVE_DOORS = {
  "/api/sse/": (path: string) => `/api/sse/${path.replace(".", "/")}`,
  "/api/trpc/": (path: string) => `/api/trpc/${path}`,
} as const;
export type LiveDoor = keyof typeof LIVE_DOORS;

export type LiveStream = Readonly<{ path: string; input: unknown }>;

/** Every subscription the installed modules declare, as `namespace.name`. */
export function declaredLiveStreams(): LiveStream[] {
  return processModules.flatMap((module) =>
    (module.transports ?? []).flatMap((transport) => {
      if (transport.protocol !== "trpc" || !("contract" in transport)) return [];
      const { contract, namespace } = transport;
      if (typeof contract !== "object" || contract === null || !("members" in contract)) return [];
      const members = contract.members as Record<string, { kind: string; input?: unknown }>;
      return Object.entries(members)
        .filter(([, member]) => member.kind === "subscription")
        .map(([name, { input }]) => ({ path: `${String(namespace)}.${name}`, input }));
    }),
  );
}

/** An input the procedure's own parser accepts: a refusal is then about the caller, never it. */
export function wellFormedInput({
  stream,
  known,
}: {
  stream: LiveStream;
  known: Readonly<Record<string, string>>;
}): unknown {
  if (!(stream.input instanceof z.ZodObject)) return undefined;
  const required = Object.entries(stream.input.shape).filter(
    ([, field]) => !(field as z.ZodType).validate(undefined),
  );
  const input = Object.fromEntries(required.map(([name]) => [name, known[name] ?? `some-${name}`]));
  const parsed = stream.input.safeParse(input);
  if (!parsed.success) {
    throw new Error(`${stream.path} needs known input values: ${parsed.error.message}`);
  }
  return input;
}

/** One open live-update request, read as it arrives until it ends or is closed. */
export class OpenLiveStream {
  static async open({
    api,
    door,
    path,
    input,
    session,
  }: {
    api: LiveApi;
    door: LiveDoor;
    path: string;
    input: unknown;
    session?: LiveSession;
  }): Promise<OpenLiveStream> {
    const reader = new AbortController();
    const query = input === undefined ? "" : `?input=${encodeURIComponent(JSON.stringify(input))}`;
    const response = await api.fetch(`${LIVE_DOORS[door](path)}${query}`, {
      headers: {
        accept: "text/event-stream",
        "sec-fetch-site": "same-origin",
        ...session?.headers,
      },
      signal: reader.signal,
    });
    return new OpenLiveStream(response, reader);
  }

  /** Everything the body carried so far. */
  body = "";
  readonly status: number;
  /** Resolves once the server ends the answer, or this reader closes it. */
  readonly ended: Promise<void>;

  private constructor(
    response: Response,
    private readonly reader: AbortController,
  ) {
    this.status = response.status;
    this.ended = this.#read(response).catch((failure: unknown) => {
      if (!reader.signal.aborted) throw failure;
    });
  }

  /** The `data:` payloads, parsed, in the order they arrived. */
  payloads(): Record<string, unknown>[] {
    return this.body
      .split("\n")
      .filter((line) => line.startsWith("data: ") && line.length > "data: ".length)
      .map((line) => JSON.parse(line.slice("data: ".length)) as Record<string, unknown>);
  }

  /** The payloads after the greeting, each an update; a refusal in their place is thrown. */
  updates(): Record<string, unknown>[] {
    const [, ...rest] = this.payloads();
    const [refusal] = rest.filter((payload) => payload.type === "error" || "code" in payload);
    if (refusal) throw new Error(`the stream was refused: ${JSON.stringify(refusal)}`);
    return rest;
  }

  async close(): Promise<void> {
    this.reader.abort();
    await this.ended;
  }

  async #read(response: Response): Promise<void> {
    const decoder = new TextDecoder();
    for await (const chunk of response.body ?? []) {
      this.body += decoder.decode(chunk, { stream: true });
    }
  }
}

/** Records what is subscribed to on the live-update channels of these tenants, until stopped. */
export function recordSubscriptions({
  api,
  tenantIds,
}: {
  api: LiveApi;
  tenantIds: readonly string[];
}): { taken: () => string[]; stop: () => void } {
  const presence = api.application.service(PresenceApi);
  const emitters = tenantIds.map((tenantId) => presence.getTenantEmitter(tenantId));
  let heard: string[] = [];
  const onListener = (event: unknown) => void heard.push(String(event));
  const probe = () => {};
  for (const emitter of emitters) {
    emitter.on("newListener", onListener);
    emitter.on("recorder_probe", probe);
    emitter.off("recorder_probe", probe);
  }
  if (heard.length !== emitters.length) throw new Error("a subscription would go unrecorded");
  heard = [];

  return {
    /** The channels subscribed to since the last ask. */
    taken: () => {
      const taken = heard;
      heard = [];
      return taken;
    },
    stop: () => {
      for (const emitter of emitters) emitter.off("newListener", onListener);
    },
  };
}

/** Everything one round of updates names. */
export type LiveUpdateSubject = Readonly<{
  marker: string;
  projectId: string;
  organizationId: string;
  userId: string;
  exportId: string;
  conversationId: string;
  turnId: string;
  anchor: string;
}>;

const TURN_KEYS_TTL_SECONDS = 600;

const PROJECT_CHANNELS = [
  "trace_updated",
  "discover_updated",
  "simulation_updated",
  "experiment_updated",
  "langy_conversation_updated",
] as const satisfies readonly PresenceProjectEvent["channel"][];

/** Publishes one round of updates, then another each `everyMs`, on every channel a stream reads. */
export function broadcastUpdates({
  api,
  redis,
  subject,
  everyMs = 200,
}: {
  api: LiveApi;
  redis: RedisConnection;
  subject: LiveUpdateSubject;
  everyMs?: number;
}): { stop: () => void } {
  const presence = api.application.service(PresenceApi);
  const { marker, projectId, organizationId, userId, exportId, conversationId, turnId } = subject;
  const turnStream = `langy:stream:{${conversationId}}:${turnId}`;
  const user = { id: userId, name: marker, image: null };
  const readHint = (tenantId: string) =>
    redis.publish(
      "eventing:read_invalidated",
      JSON.stringify({
        tenantId,
        event: JSON.stringify({ path: marker }),
        timestamp: nowInstant().epochMilliseconds,
      }),
    );
  let rounds = 0;
  const round = () => {
    rounds += 1;
    return Promise.all([
      ...PROJECT_CHANNELS.map((channel) =>
        presence.publishProjectEvent({
          projectId,
          channel,
          event: JSON.stringify({ marker, ownerUserId: userId, visibility: "private" }),
        }),
      ),
      presence.publishProjectEvent({
        projectId,
        channel: "export_progress",
        event: JSON.stringify({ exportId, type: "progress", message: marker }),
      }),
      presence.update({
        projectId,
        sessionId: marker,
        user,
        location: { lens: "traces", route: { traceId: `trace-${rounds}` } },
      }),
      presence.broadcastCursor({
        projectId,
        sessionId: marker,
        user,
        payload: { anchor: subject.anchor, x: 0.5, y: 0.5 },
      }),
      readHint(organizationId),
      redis.publish(
        "eventing:read_invalidated",
        upgradeReadHintMessage({
          hint: {
            path: "upgrade.run",
            runId: marker,
            phase: null,
            release: null,
            outcome: "running",
          },
          timestamp: nowInstant().epochMilliseconds,
        }),
      ),
      redis.xadd(turnStream, "*", "p", JSON.stringify({ type: "delta", text: marker })),
      redis.expire(turnStream, TURN_KEYS_TTL_SECONDS),
    ]);
  };
  const failures: unknown[] = [];
  const timer = setInterval(() => void round().catch((error) => failures.push(error)), everyMs);

  return {
    stop: () => {
      clearInterval(timer);
      if (failures.length > 0) throw new AggregateError(failures, "an update was not published");
    },
  };
}

/** The tenants a round of updates is published to, the platform's own scope included. */
export function tenantsOf(subject: LiveUpdateSubject): string[] {
  return [subject.projectId, subject.organizationId, subject.userId, UPGRADE_READ_HINT_SCOPE];
}

/** Lets `userId` read one Langy turn, as the turn's start does. */
export async function letReadTurn({
  redis,
  subject: { projectId, conversationId, turnId, userId },
}: {
  redis: RedisConnection;
  subject: LiveUpdateSubject;
}): Promise<void> {
  await redis.set(
    `langy:turn-access:{${conversationId}}:${turnId}`,
    JSON.stringify({ projectId, conversationId, turnId, userId }),
    "EX",
    TURN_KEYS_TTL_SECONDS,
  );
}

/** A connection history whose newest event is a new one at every read. */
export function movingConnectionHistory(api: LiveApi): void {
  let reads = 0;
  vi.spyOn(
    api.application.service(IdentityApi).ssoConnectionHistory(),
    "getHistory",
  ).mockImplementation(async () => {
    reads += 1;
    return [
      { eventId: `event-${reads}`, occurredAtMs: reads, summary: "Changed", carriedOver: false },
    ];
  });
}

/** Makes a person a platform operator, and answers once the grant is readable. */
export async function makePlatformOperator({
  api,
  userId,
}: {
  api: LiveApi;
  userId: string;
}): Promise<{ remove: () => Promise<void> }> {
  const authz = api.application.service(AuthzApi);
  const actor = { type: "system", id: "live-updates-fixture" } as const;
  const { grantId } = await authz.grantPlatformOperator({
    principal: { type: "user", id: userId },
    caller: { type: "system" },
    actor,
  });
  await vi.waitFor(
    async () => {
      const operators = await authz.listPlatformOperators();
      if (!operators.some((operator) => operator.userId === userId)) throw new Error("not yet");
    },
    { timeout: 30_000, interval: 200 },
  );

  return {
    // On a database with no other operator, only a deactivated one's grant can be taken back.
    remove: async () => {
      await authz.recordUserDeactivated({
        userId,
        occurredAt: nowInstant().epochMilliseconds,
      });
      await authz.revokePlatformOperator({
        grantId,
        caller: { type: "system" },
        actor,
        reason: "user-erased",
      });
    },
  };
}
