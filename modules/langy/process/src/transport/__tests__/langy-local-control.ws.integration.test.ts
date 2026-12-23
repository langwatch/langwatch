/**
 * @vitest-environment node
 * Local control socket end-to-end across two replicas sharing one real Redis.
 * @see specs/langy/langy-local-control.feature, specs/langy/langy-local-permissions.feature
 */

import { createServer, type Server } from "node:http";

import { WebSocketHost } from "@langwatch/api";
import type { ApiKeyApi, ResolvedApiKeyCredential } from "@langwatch/api-key-contract";
import { bindRestCredential } from "@langwatch/api/rest";
import { HandledError } from "@langwatch/handled-error";
import {
  LangyTurnInProgressError,
  LOCAL_CONTROL_PROTOCOL_VERSION,
} from "@langwatch/langy-contract";
import type { LangyApi } from "@langwatch/langy-contract";
import {
  type RedisConnection,
  RedisConnectionService,
  SessionStateStoreFactory,
} from "@langwatch/redis-client";
import type { SessionStateStore } from "@langwatch/redis-client/session-state";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nanoid } from "nanoid";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";

import { testRedisUrl } from "../../__tests__/support/test-redis-url.ts";
import { RedisLangyLocalWorkspaceChannel } from "../../channels/redis/redis.langy-local-workspace.channel.ts";
import type { LocalCallLookup } from "../../features/local-control/services/langy-local-call-dispatcher.service.ts";
import { LocalControlConnectionService } from "../../features/local-control/services/langy-local-control-connection.service.ts";
import { LocalControlLongPollService } from "../../features/local-control/services/langy-local-control-long-poll.service.ts";
import type { LocalControlRuntime } from "../../features/local-control/services/langy-local-control-runtime.service.ts";
import { LangyLocalControlRuntimeService } from "../../features/local-control/services/langy-local-control-runtime.service.ts";
import { LocalControlSessionCoreService } from "../../features/local-control/services/langy-local-session.service.ts";
import { LangyLocalCallRedisRepository } from "../../repositories/redis/redis.langy-local-call.repository.ts";
import { LangyLocalControlRequestRedisRepository } from "../../repositories/redis/redis.langy-local-control-request.repository.ts";
import { LangyLocalPresenceRedisRepository } from "../../repositories/redis/redis.langy-local-presence.repository.ts";
import { LangyLocalUserWaitRedisRepository } from "../../repositories/redis/redis.langy-local-user-wait.repository.ts";
import { presenceKey } from "../../rules/langy-local-control-keys.rules.ts";
import { localControlSessionKeyDoor } from "../langy-local-control-connect.rest.ts";
import {
  CONTROL_CONNECT_PATH,
  createLangyLocalControlWebSocketProtocol,
} from "../langy-local-control.ws.ts";

function frameText(raw: WebSocket.RawData): string {
  if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
  if (Buffer.isBuffer(raw)) return raw.toString("utf8");
  return Buffer.from(raw).toString("utf8");
}

const ns = `local-control-${nanoid(8)}`;

let connection: RedisConnection;
const organizationId = `org_${nanoid(10)}`;
const projectId = `project_${nanoid(10)}`;
/** A project key: a real credential, and the wrong kind here. */
const projectApiKey = `sk-lw-${nanoid(48)}`;
/** The developer's own key: a real credential, and the wrong kind here. */
const personalToken = `sk-lw-${nanoid(48)}`;
const userId = `user_${nanoid(10)}`;

/**
 * The conversation and turn one test shares a folder with. Fresh per test, so
 * a card or a call left pending by the test before cannot answer for this one.
 */
let conversationId = `conv_${nanoid(10)}`;
let turnId = `turn_${nanoid(10)}`;

/** What the injected conversation read answers, per test. */
let conversationRow: {
  id: string;
  title: string | null;
  currentTurnId: string | null;
  lastModel: string | null;
} | null;

/** Every turn the platform started because a folder connected. */
let startedTurns: { text: string; idempotencyKey: string; startedByApiKeyId?: string }[] = [];
/** What the next turn start does, so the busy-turn case is a real refusal. */
let turnStartOutcome: "ok" | "in_progress" = "ok";

/** Every durable event the core and the wait service dispatched. */
let events: { name: string; data: Record<string, unknown> }[] = [];
/** Every live stream entry the cards wrote. */
let liveEntries: { kind: string; payload: Record<string, unknown> }[] = [];
/** Every line written straight into the transcript, starting no turn. */
let recordedMessages: { role: string; text: string }[] = [];

/** Whether the conversation's model may skip the permission cards. */
let skipAllowed = false;

type Pod = {
  runtime: LocalControlRuntime;
  core: LocalControlSessionCoreService;
  gateway: LocalControlConnectionService;
  sockets: WebSocketHost;
  longPoll: LocalControlLongPollService;
  server: Server;
  url: string;
};

let podA: Pod;
let podB: Pod;

/**
 * The session keys this suite mints and the directory that resolves them. A
 * stand-in for the API-key service, because approving a control request mints
 * through a port this process composes to a refusal.
 */
const mintedKeys = new Map<string, { apiKeyId: string; userId: string }>();

/** What `personalToken` resolves to: a real key of the project, not a session key. */
const personalKey = { apiKeyId: `apikey_${nanoid(10)}`, userId };

const apiKeys = createApiFixture<ApiKeyApi>({
  async findResolvedToken({ token }: { token: string }): Promise<ResolvedApiKeyCredential | null> {
    // The developer's own key resolves like any other real key: it belongs to
    // a person, and it is simply not the key approving a control request
    // mints. That is what separates "wrong kind" from "not a key at all", and
    // a directory that knows only the minted keys collapses the two.
    const minted = mintedKeys.get(token) ?? (token === personalToken ? personalKey : undefined);
    if (!minted) return null;
    return {
      type: "apiKey",
      apiKeyId: minted.apiKeyId,
      userId: minted.userId,
      organizationId,
      ingestSourceType: null,
      ingestionTemplateId: null,
      isLangySessionKey: mintedKeys.has(token),
      project: {
        id: projectId,
        name: "Local Control Project",
        slug: "local-control-project",
        teamId: "team_local_control",
        organizationId,
        isPersonal: false,
        ownerUserId: null,
        kind: "application",
      },
    };
  },
});

function testPorts({
  store,
  workspace,
}: {
  store: SessionStateStore;
  workspace: RedisLangyLocalWorkspaceChannel;
}) {
  const runtime = LangyLocalControlRuntimeService.create({
    calls: LangyLocalCallRedisRepository.create({ store }),
    userWaits: LangyLocalUserWaitRedisRepository.create({ store }),
    controlRequests: LangyLocalControlRequestRedisRepository.create({ store }),
    presence: LangyLocalPresenceRedisRepository.create({ store }),
    workspace,
    projects: {
      getOrganizationId: async () => organizationId,
      getSlug: async () => "acme-shop",
    },
    mintSessionKey: async ({ userId: owner }) => {
      const token = `sk-lw-${nanoid(48)}`;
      const apiKeyId = `key_${nanoid(10)}`;
      mintedKeys.set(token, { apiKeyId, userId: owner });
      return { token, apiKeyId };
    },
    offlineWaitMs: 200,
    pollIntervalMs: 25,
    events: {
      async startUserWait(data) {
        events.push({ name: "user_wait_started", data });
      },
      async endUserWait(data) {
        events.push({ name: "user_wait_ended", data });
      },
    },
    buffer: {
      async appendLocalPermission({ entry }) {
        liveEntries.push({ kind: "local_permission", payload: entry });
      },
      async appendQuestion({ entry }) {
        liveEntries.push({ kind: "question", payload: entry });
      },
      async appendStatus({ status }) {
        liveEntries.push({ kind: "status", payload: { status } });
      },
      async heartbeat() {
        // The turn's liveness key; these pods assert on the calls, not on it.
      },
    },
  });
  const core = LocalControlSessionCoreService.create({
    apiKeys,
    readCredential: (header) => {
      const authorization = header("authorization") ?? "";
      const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
      return token ? { token, projectId: header("x-project-id") ?? null } : null;
    },
    actors: {
      async findById() {
        return {
          id: userId,
          name: "Rogerio",
          email: `owner-${ns}@example.com`,
          emailVerified: true,
          image: null,
          pendingSsoSetup: false,
          createdAt: new Date(0),
          updatedAt: new Date(0),
          lastLoginAt: null,
          deactivatedAt: null,
        };
      },
    },
    baseHost: "https://app.langwatch.ai",
    workspace: runtime.workspace,
    presence: runtime.presence,
    dispatcher: runtime.dispatcher,
    waits: runtime.waits,
    requests: runtime.requests,
    conversations: {
      async findByIdVisible() {
        return conversationRow;
      },
      async recordUserMessage({ parts, role }) {
        recordedMessages.push({
          role: role ?? "user",
          text: parts
            .map((part) => (part.type === "text" && typeof part.text === "string" ? part.text : ""))
            .join(""),
        });
        return { messageId: "msg_1" };
      },
    },
    events: {
      async connectLocalWorkspace(data) {
        events.push({ name: "local_workspace_connected", data });
      },
      async disconnectLocalWorkspace(data) {
        events.push({ name: "local_workspace_disconnected", data });
      },
    },
    buffer: {
      async appendLocalWorkspace({ entry }) {
        liveEntries.push({ kind: "local_workspace", payload: entry });
      },
    },
    skipGate: async () => ({ allowed: skipAllowed }),
    turns: {
      async start({ text, idempotencyKey, startedByApiKeyId }) {
        if (turnStartOutcome === "in_progress") {
          throw new LangyTurnInProgressError();
        }
        startedTurns.push({
          text,
          idempotencyKey,
          ...(startedByApiKeyId ? { startedByApiKeyId } : {}),
        });
      },
    },
  });
  return { runtime, core };
}

async function startPod(): Promise<Pod> {
  const { runtime, core } = testPorts({
    store: SessionStateStoreFactory.redis(connection),
    workspace: RedisLangyLocalWorkspaceChannel.create(connection),
  });
  const server = createServer((_request, response) => {
    response.statusCode = 404;
    response.end();
  });
  const gateway = LocalControlConnectionService.create({
    core,
    pingIntervalMs: 200,
    pongWaitMs: 150,
  });
  const longPoll = LocalControlLongPollService.create({
    core,
    holdMs: 300,
    pollIntervalMs: 25,
  });
  const sessionKeyDoor = localControlSessionKeyDoor.open(
    createApiFixture<LangyApi>({
      verifyLocalControlSessionKey: (presented) => longPoll.verifySessionKey(presented),
    }),
  );
  const sockets = WebSocketHost.create();
  sockets.mount(
    createLangyLocalControlWebSocketProtocol(),
    () =>
      createApiFixture<LangyApi>({
        acceptLocalControlConnection: (connection, opened) => gateway.accept(connection, opened),
      }),
    { middlewareBindings: [bindRestCredential("session_key", () => sessionKeyDoor)] },
  );
  server.on("upgrade", (request, socket, head) => sockets.upgrade(request, socket, head));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port bound");
  const { port } = address;
  return {
    runtime,
    core,
    gateway,
    sockets,
    longPoll,
    server,
    url: `ws://127.0.0.1:${port}`,
  };
}

async function stopPod(pod: Pod): Promise<void> {
  await pod.gateway.close();
  await pod.sockets.close();
  await pod.longPoll.close();
  await pod.runtime.workspace.close();
  await new Promise<void>((resolve) => pod.server.close(() => resolve()));
}

type Frame = Record<string, unknown> & { type: string };

/** The environment checklist the command line sends with its register frame. */
function workspaceInfo() {
  return {
    root: "/Users/dev/acme-app",
    name: "acme-app",
    gitBranch: "main",
    gitRemote: "git@github.com:acme/acme-app.git",
    gitDirty: false,
    os: "darwin",
    nodeVersion: "24.11.1",
    pythonVersion: "3.12.4",
    ghAuthenticated: true,
    packageManager: "pnpm",
  };
}

/** A minimal `langwatch langy --share-control`: one socket, frames both ways. */
class FakeCli {
  readonly frames: Frame[] = [];
  private readonly waiters: ((frame: Frame) => void)[] = [];
  readonly socket: WebSocket;

  constructor({ url, token, instanceId }: { url: string; token: string; instanceId?: string }) {
    this.instanceId = instanceId ?? `lci_${nanoid(6)}`;
    this.socket = new WebSocket(`${url}${CONTROL_CONNECT_PATH}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Project-Id": projectId,
      },
    });
    this.socket.on("message", (raw) => {
      const frame = JSON.parse(frameText(raw)) as Frame;
      this.frames.push(frame);
      for (const waiter of this.waiters.splice(0)) waiter(frame);
    });
  }

  readonly instanceId: string;

  async open(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.socket.once("open", resolve);
      this.socket.once("error", reject);
    });
  }

  send(frame: Record<string, unknown>): void {
    this.socket.send(JSON.stringify({ protocol: LOCAL_CONTROL_PROTOCOL_VERSION, ...frame }));
  }

  register(inFlightCallIds: string[] = []): void {
    this.send({
      type: "register",
      cli: { name: "langwatch", version: "1.0.0" },
      instance: {
        id: this.instanceId,
        hostname: "rogerio-mbp",
        username: "dev",
        pid: 4242,
        startedAt: new Date().toISOString(),
        inFlightCallIds,
      },
      workspace: workspaceInfo(),
    });
  }

  next(type: string, timeoutMs = 5_000): Promise<Frame> {
    const seen = this.frames.find((frame) => frame.type === type);
    if (seen) {
      this.frames.splice(this.frames.indexOf(seen), 1);
      return Promise.resolve(seen);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`no ${type} frame inside ${timeoutMs}ms`)),
        timeoutMs,
      );
      const waiter = (frame: Frame) => {
        if (frame.type !== type) {
          this.waiters.push(waiter);
          return;
        }
        clearTimeout(timer);
        this.frames.splice(this.frames.indexOf(frame), 1);
        resolve(frame);
      };
      this.waiters.push(waiter);
    });
  }

  close(): void {
    this.socket.close();
  }

  closed(): Promise<{ code: number }> {
    return new Promise((resolve) => this.socket.once("close", (code) => resolve({ code })));
  }
}

/** A fresh control request, approved, with the session key it minted. */
async function approvedSessionKey(pod: Pod): Promise<string> {
  const request = await pod.runtime.requests.create({
    projectId,
    projectName: "Local Control Project",
    userId,
    conversationId,
    conversationTitle: "Instrument tracing",
    conversationUrl: `/?langyConversation=${conversationId}`,
  });
  const approved = await pod.runtime.requests.approve({
    requestId: request.id,
    userId,
    projectId,
  });
  return approved.sessionKey;
}

async function shareFolder(
  pod: Pod,
  token: string,
  over: { inFlightCallIds?: string[]; instanceId?: string } = {},
): Promise<{ cli: FakeCli; registered: Frame }> {
  const cli = new FakeCli({
    url: pod.url,
    token,
    ...(over.instanceId ? { instanceId: over.instanceId } : {}),
  });
  await cli.open();
  cli.register(over.inFlightCallIds ?? []);
  const registered = await cli.next("registered");
  return { cli, registered };
}

/** Nothing of this type arrived inside the window. */
/** "connected", or the code the presence read refused with. */
async function presenceState(pod: Pod, conversationId: string): Promise<string> {
  return pod.runtime.presence.getByConversationId(conversationId).then(
    () => "connected",
    (error: unknown) => {
      if (HandledError.isHandled(error)) return error.code;
      throw error;
    },
  );
}

async function noFrame(cli: FakeCli, type: string, withinMs = 1_500): Promise<boolean> {
  const arrived = await cli
    .next(type, withinMs)
    .then(() => true)
    .catch(() => false);
  return !arrived;
}

beforeAll(async () => {
  connection = new RedisConnectionService().connect({
    url: testRedisUrl(),
    clusterEndpoints: process.env.REDIS_CLUSTER_ENDPOINTS,
    dbIndex: process.env.REDIS_DB_INDEX,
  })!;
  if (!connection) throw new Error("These tests need a real Redis");

  podA = await startPod();
  podB = await startPod();
});

beforeEach(() => {
  conversationId = `conv_${nanoid(10)}`;
  turnId = `turn_${nanoid(10)}`;
  conversationRow = {
    id: conversationId,
    title: "Instrument tracing",
    currentTurnId: null,
    lastModel: "anthropic/claude-fable-5-1",
  };
  startedTurns = [];
  turnStartOutcome = "ok";
  events = [];
  liveEntries = [];
  recordedMessages = [];
  skipAllowed = false;
});

afterAll(async () => {
  await stopPod(podA);
  await stopPod(podB);
  connection.disconnect();
});

const stateOf = (lookup: LocalCallLookup) => (lookup.kind === "hit" ? lookup.call.state : "gone");

describe("given an approved control request", () => {
  describe("when the command line connects", () => {
    /** @scenario "A connected folder shows on the card and in the panel header" */
    it("records the folder path, the machine and the branch", async () => {
      const key = await approvedSessionKey(podA);
      const { cli, registered } = await shareFolder(podA, key);

      const connected = await podA.runtime.presence.getByConversationId(conversationId);
      expect(connected.workspace.root).toBe("/Users/dev/acme-app");
      expect(connected.hostname).toBe("rogerio-mbp");
      expect(connected.workspace.gitBranch).toBe("main");
      expect(registered.conversation).toMatchObject({ id: conversationId });

      cli.close();
      await cli.closed();
    });

    it("keeps refreshing presence while the socket stays open", async () => {
      const key = await approvedSessionKey(podA);
      const { cli } = await shareFolder(podA, key);
      // Let the writes registration itself makes settle, so the baseline is
      // the record as it stands with nothing but the heartbeat left to move it.
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const before = (await podA.runtime.presence.getByConversationId(conversationId)).lastSeenAt;
      expect(before).toBeDefined();

      // Five ping periods of an idle but healthy socket. The presence record
      // has to move: it expires thirty seconds after the last refresh, so a
      // heartbeat that never runs takes the folder offline mid-turn while the
      // command line is still connected.
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const after = (await podA.runtime.presence.getByConversationId(conversationId)).lastSeenAt;
      expect(after).toBeGreaterThan(before!);

      cli.close();
      await cli.closed();
    });

    /** @scenario "The connection carries what Langy would otherwise probe" */
    it("carries the checklist Langy would spend a turn asking for", async () => {
      const key = await approvedSessionKey(podA);
      const { cli } = await shareFolder(podA, key);
      await expect
        .poll(() => events.some((event) => event.name === "local_workspace_connected"), {
          timeout: 5_000,
        })
        .toBe(true);

      const connectedEvent = events.find((event) => event.name === "local_workspace_connected");
      expect(connectedEvent?.data.workspace).toMatchObject({
        root: "/Users/dev/acme-app",
        gitBranch: "main",
        gitRemote: "git@github.com:acme/acme-app.git",
        gitDirty: false,
        os: "darwin",
        nodeVersion: "24.11.1",
        pythonVersion: "3.12.4",
        ghAuthenticated: true,
        packageManager: "pnpm",
      });

      cli.close();
      await cli.closed();
    });

    /** @scenario "Connecting starts the next turn on its own" */
    it("starts one turn that carries nothing the card already shows", async () => {
      const key = await approvedSessionKey(podA);
      const { cli } = await shareFolder(podA, key);
      await expect.poll(() => startedTurns.length, { timeout: 5_000 }).toBe(1);

      // The card beside this line already carries the whole path, the machine
      // and the branch. Saying any of it again filled the panel with the same
      // sentence twice.
      expect(startedTurns[0]?.text).toBe("Local folder connected");
      expect(startedTurns[0]?.idempotencyKey).toMatch(/^local-connect:langyctlreq_/);
      expect(startedTurns[0]?.startedByApiKeyId).toBeTruthy();

      cli.close();
      await cli.closed();
    });

    /** @scenario "Connecting while a turn runs does not start a second turn" */
    it("records the connection and leaves the running turn alone", async () => {
      turnStartOutcome = "in_progress";
      const key = await approvedSessionKey(podA);
      const { cli } = await shareFolder(podA, key);
      await expect
        .poll(() => events.some((event) => event.name === "local_workspace_connected"), {
          timeout: 5_000,
        })
        .toBe(true);

      expect(startedTurns).toEqual([]);
      expect(await presenceState(podA, conversationId)).toBe("connected");

      cli.close();
      await cli.closed();
    });
  });

  describe("when the credential is not the minted session key", () => {
    /** @scenario "The CLI connects with the session key alone" */
    it("refuses the connection and names the reason", async () => {
      const own = new FakeCli({ url: podA.url, token: personalToken });
      await own.open();
      own.register();
      const refusedOwn = await own.next("refused");

      expect(refusedOwn.code).toBe("key_type_not_allowed");
      expect(String(refusedOwn.message)).toContain("langwatch langy");
      await own.closed();

      // A project key is not even a bearer credential here, so it is refused
      // as invalid rather than as the wrong kind.
      const project = new FakeCli({ url: podA.url, token: projectApiKey });
      await project.open();
      project.register();
      expect((await project.next("refused")).code).toBe("api_key_invalid");
      await project.closed();
    });
  });
});

describe("given a folder shared with the conversation", () => {
  let key: string;
  let cli: FakeCli;

  beforeEach(async () => {
    key = await approvedSessionKey(podA);
    cli = (await shareFolder(podA, key)).cli;
  });

  afterEach(async () => {
    cli.close();
    await cli.closed();
  });

  describe("when Langy places a call from the replica that holds the socket", () => {
    /** @scenario "A local call travels to the CLI and its result comes back" */
    it("delivers the call and returns the result to the caller", async () => {
      const call = await podA.runtime.dispatcher.start({
        projectId,
        conversationId,
        turnId,
        call: { tool: "local_ls", params: { path: "." } },
        timeoutMs: 30_000,
      });
      const frame = await cli.next("call");

      expect(frame.call).toMatchObject({
        callId: call.callId,
        tool: "local_ls",
      });
      cli.send({ type: "ack", callId: call.callId });
      cli.send({
        type: "result",
        callId: call.callId,
        ok: true,
        text: "package.json\nsrc",
      });

      const answer = await podA.runtime.dispatcher.poll({
        callId: call.callId,
        holdMs: 5_000,
      });
      expect(answer).toMatchObject({
        outcome: "polled",
        answer: { state: "done", ok: true, text: "package.json\nsrc" },
      });
    });
  });

  describe("when the call lands on the replica that does not hold the socket", () => {
    /** @scenario "A call and its socket can be on different pods" */
    it("still delivers it, and the result still reaches the caller", async () => {
      const call = await podB.runtime.dispatcher.start({
        projectId,
        conversationId,
        turnId,
        call: { tool: "local_read", params: { path: "src/index.ts" } },
        timeoutMs: 30_000,
      });
      const frame = await cli.next("call");
      expect(frame.call).toMatchObject({ callId: call.callId });

      cli.send({
        type: "result",
        callId: call.callId,
        ok: true,
        text: "export const app = 1;",
      });
      const answer = await podB.runtime.dispatcher.poll({
        callId: call.callId,
        holdMs: 5_000,
      });
      expect(answer).toMatchObject({ outcome: "polled", answer: { state: "done", ok: true } });
    });
  });

  describe("when a command runs in the background", () => {
    /** @scenario "A background command returns at once with its process and log" */
    it("answers with the process id and the log path", async () => {
      const call = await podA.runtime.dispatcher.start({
        projectId,
        conversationId,
        turnId,
        call: {
          tool: "local_bash",
          params: { command: "pnpm dev", background: true },
        },
        timeoutMs: 30_000,
      });
      await cli.next("call");
      cli.send({
        type: "result",
        callId: call.callId,
        ok: true,
        text: "started in the background",
        output: {
          exitCode: null,
          stdout: "",
          stderr: "",
          truncated: false,
          pid: 51234,
          logPath: ".langwatch/langy-logs/pnpm-dev.log",
          durationMs: 12,
        },
      });

      const answer = await podA.runtime.dispatcher.poll({
        callId: call.callId,
        holdMs: 5_000,
      });
      expect(answer).toMatchObject({
        outcome: "polled",
        answer: { output: { pid: 51234, logPath: ".langwatch/langy-logs/pnpm-dev.log" } },
      });
    });
  });

  describe("when the command line asks for the developer's permission", () => {
    /** @scenario "The skip choice is offered on the permission card" */
    it("offers the skip switch when the model is allowed to skip", async () => {
      skipAllowed = true;
      const call = await podA.runtime.dispatcher.start({
        projectId,
        conversationId,
        turnId,
        call: { tool: "local_bash", params: { command: "pnpm typecheck" } },
        timeoutMs: 30_000,
      });
      await cli.next("call");
      cli.send({
        type: "permission_required",
        callId: call.callId,
        summary: "pnpm typecheck",
        pattern: "pnpm *",
        reason: "not on the read-only list",
        skipOffered: true,
      });

      await expect
        .poll(() => liveEntries.filter((e) => e.kind === "local_permission"), {
          timeout: 5_000,
        })
        .toHaveLength(1);
      const card = liveEntries.find((e) => e.kind === "local_permission");
      expect(card?.payload).toMatchObject({
        summary: "pnpm typecheck",
        pattern: "pnpm *",
        skipOffered: true,
        workspaceName: "acme-app",
        hostname: "rogerio-mbp",
        status: "pending",
      });
      expect(stateOf(await podA.runtime.dispatcher.getCall(call.callId))).toBe(
        "awaiting_permission",
      );
    });

    /** @scenario "The session grant button names every pattern the click covers" */
    it("carries every pattern of the chain, and the limit the command runs under", async () => {
      const call = await podA.runtime.dispatcher.start({
        projectId,
        conversationId,
        turnId,
        call: {
          tool: "local_bash",
          params: {
            command: "git fetch origin && git checkout -b langy/x origin/main",
          },
        },
        timeoutMs: 30_000,
      });
      await cli.next("call");
      cli.send({
        type: "permission_required",
        callId: call.callId,
        summary: "git fetch origin && git checkout -b langy/x origin/main",
        pattern: "git fetch",
        reason: "changes the git repository and reaches the network",
        skipOffered: true,
        timeoutSeconds: 300,
        segments: [
          {
            command: "git fetch origin",
            pattern: "git fetch",
            readOnly: false,
          },
          {
            command: "git checkout -b langy/x origin/main",
            pattern: "git checkout",
            readOnly: false,
          },
        ],
      });

      await expect
        .poll(() => liveEntries.filter((e) => e.kind === "local_permission"), {
          timeout: 5_000,
        })
        .toHaveLength(1);
      expect(liveEntries.find((e) => e.kind === "local_permission")?.payload).toMatchObject({
        patterns: ["git fetch", "git checkout"],
        timeoutSeconds: 300,
      });
    });

    /** @scenario "A model outside the allowed list cannot skip" */
    it("hides the skip switch when the model is not allowed to skip", async () => {
      skipAllowed = false;
      const call = await podA.runtime.dispatcher.start({
        projectId,
        conversationId,
        turnId,
        call: { tool: "local_bash", params: { command: "rm -rf build" } },
        timeoutMs: 30_000,
      });
      await cli.next("call");
      cli.send({
        type: "permission_required",
        callId: call.callId,
        summary: "rm -rf build",
        pattern: "rm *",
        reason: "removes files",
        skipOffered: true,
      });

      await expect
        .poll(() => liveEntries.filter((e) => e.kind === "local_permission"), {
          timeout: 5_000,
        })
        .toHaveLength(1);
      expect(liveEntries.find((e) => e.kind === "local_permission")?.payload).toMatchObject({
        skipOffered: false,
      });
    });
  });

  describe("when the developer answers the permission card", () => {
    /** @scenario "Allowing once runs the command and returns its output" */
    it("sends the decision to the command line and the call runs", async () => {
      const call = await podA.runtime.dispatcher.start({
        projectId,
        conversationId,
        turnId,
        call: { tool: "local_bash", params: { command: "pnpm typecheck" } },
        timeoutMs: 30_000,
      });
      await cli.next("call");
      cli.send({
        type: "permission_required",
        callId: call.callId,
        summary: "pnpm typecheck",
        pattern: "pnpm *",
        reason: "not on the read-only list",
        skipOffered: true,
      });
      await expect
        .poll(() => podA.runtime.waits.listPending({ conversationId, turnId }), {
          timeout: 5_000,
        })
        .toHaveLength(1);

      const [wait] = await podA.runtime.waits.listPending({
        conversationId,
        turnId,
      });
      // The answer is given on the OTHER replica, the way a browser's request
      // lands wherever the load balancer sends it.
      await podB.runtime.waits.answer({
        waitId: wait!.waitId,
        userId,
        decision: "allow_once",
      });

      const permission = await cli.next("permission");
      expect(permission).toMatchObject({
        callId: call.callId,
        decision: "allow_once",
      });
    });
  });

  describe("when the developer answers in the terminal", () => {
    /** Raises one card and hands back the wait the command line is holding. */
    const askAndWait = async (command: string) => {
      const call = await podA.runtime.dispatcher.start({
        projectId,
        conversationId,
        turnId,
        call: { tool: "local_bash", params: { command } },
        timeoutMs: 30_000,
      });
      await cli.next("call");
      cli.send({
        type: "permission_required",
        callId: call.callId,
        summary: command,
        pattern: "uv",
        reason: "runs the project's own checks",
        skipOffered: true,
      });
      // A plain wait, not an assertion: this helper runs outside the test body.
      const deadline = Date.now() + 5_000;
      for (;;) {
        const [wait] = await podA.runtime.waits.listPending({
          conversationId,
          turnId,
        });
        if (wait) return { callId: call.callId, waitId: wait.waitId };
        if (Date.now() > deadline) {
          throw new Error(`no card was raised for ${command} inside 5s`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };

    /** @scenario "An answer given in the terminal settles the card" */
    /** @scenario "The command line reports an answer given in the terminal" */
    it("settles the card from the frame and records where it was answered", async () => {
      const { callId, waitId } = await askAndWait("uv run pytest");

      cli.send({
        type: "permission_answered",
        callId,
        decision: "allow_pattern",
        patterns: ["uv"],
      });

      await expect
        .poll(() => podA.runtime.waits.getWait(waitId), { timeout: 5_000 })
        .toMatchObject({
          state: "answered",
          decision: "allow_pattern",
          source: "terminal",
        });
      expect(
        events.find((event) => event.name === "user_wait_ended" && event.data.waitId === waitId)
          ?.data,
      ).toMatchObject({ outcome: "answered", source: "terminal" });
      expect(
        liveEntries.filter((entry) => entry.kind === "local_permission").at(-1)?.payload,
      ).toMatchObject({ status: "answered", source: "terminal" });
    });

    /** @scenario "The ask keeps the first answer it was given" */
    it("keeps the card's answer when the terminal answers afterwards", async () => {
      const { callId, waitId } = await askAndWait("uv run ruff check");

      await podB.runtime.waits.answer({
        waitId,
        userId,
        decision: "allow_once",
      });
      await cli.next("permission");

      cli.send({
        type: "permission_answered",
        callId,
        decision: "deny",
      });

      // Nothing to poll for on a frame that changes nothing, so the assertion
      // waits out the round trip the frame would have needed.
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await podA.runtime.waits.getWait(waitId)).toMatchObject({
        state: "answered",
        decision: "allow_once",
        source: "panel",
      });
    });

    // ADR-232 d9: only the folder's owner settles its permissions, through the owner's socket.
    it("ignores a teammate's terminal answer, and the owner's still settles the card", async () => {
      const { callId, waitId } = await askAndWait("uv run mypy");
      const teammate = `user_${nanoid(10)}`;

      await podA.core.permissionAnswered(
        {
          instanceId: "lci_teammate",
          conversationId,
          projectId,
          userId: teammate,
          requestId: `lcr_${ns}_teammate`,
          apiKeyId: "key_teammate",
          workspaceName: "acme-app",
          hostname: "teammate-mbp",
          connectedAt: Date.now(),
          workspace: workspaceInfo(),
        },
        {
          type: "permission_answered",
          protocol: LOCAL_CONTROL_PROTOCOL_VERSION,
          callId,
          decision: "allow_once",
        },
      );
      expect(await podA.runtime.waits.getWait(waitId)).toMatchObject({ state: "pending" });

      cli.send({ type: "permission_answered", callId, decision: "deny" });
      await expect
        .poll(() => podA.runtime.waits.getWait(waitId), { timeout: 5_000 })
        .toMatchObject({ state: "answered", decision: "deny", answeredBy: userId });
    });

    it("refuses a teammate's approval of the owner's control request", async () => {
      const request = await podA.runtime.requests.create({
        projectId,
        projectName: "Local Control Project",
        userId,
        conversationId,
        conversationTitle: "Instrument tracing",
        conversationUrl: `/?langyConversation=${conversationId}`,
      });

      await expect(
        podA.runtime.requests.approve({
          requestId: request.id,
          userId: `user_${nanoid(10)}`,
          projectId,
        }),
      ).rejects.toMatchObject({ code: "langy_local_request_invalid" });
    });
  });
});

describe("given a folder whose socket dropped", () => {
  /** @scenario "The connection survives a network blip" */
  it("keeps the folder connected and delivers the call after the reconnect", async () => {
    const key = await approvedSessionKey(podA);
    const first = await shareFolder(podA, key);
    first.cli.socket.terminate();
    await first.cli.closed();

    // A network drop is not a decision: the folder is still shared.
    expect(await presenceState(podA, conversationId)).toBe("connected");

    const call = await podB.runtime.dispatcher.start({
      projectId,
      conversationId,
      turnId,
      call: { tool: "local_ls", params: { path: "." } },
      timeoutMs: 30_000,
    });

    const second = await shareFolder(podA, key);
    const frame = await second.cli.next("call");
    expect(frame.call).toMatchObject({ callId: call.callId });

    second.cli.close();
    await second.cli.closed();
  });
});

describe("given a command that outlives the folder record", () => {
  /** @scenario "A pause on the platform does not disconnect a live folder" */
  it("writes the record again from the open socket, and the next call runs", async () => {
    const key = await approvedSessionKey(podA);
    const { cli } = await shareFolder(podA, key);
    const call = await podA.runtime.dispatcher.start({
      projectId,
      conversationId,
      turnId,
      call: { tool: "local_bash", params: { command: "uv run pytest" } },
      timeoutMs: 600_000,
    });
    await cli.next("call");
    cli.send({ type: "ack", callId: call.callId });

    // What a pod that stopped for longer than the record lives leaves behind:
    // the key is gone, and no clock of its own ran while it went. The socket,
    // the command line and the command are untouched.
    await connection.del(presenceKey(conversationId));
    expect(await presenceState(podA, conversationId)).toBe("langy_local_workspace_offline");

    await expect
      .poll(() => presenceState(podA, conversationId), {
        timeout: 5_000,
      })
      .toBe("connected");
    const restored = await podA.runtime.presence.getByConversationId(conversationId);
    expect(restored.workspace.root).toBe("/Users/dev/acme-app");
    expect(restored.instanceId).toBe(cli.instanceId);

    cli.send({
      type: "result",
      callId: call.callId,
      ok: true,
      text: "2 passed",
    });
    const next = await podA.runtime.dispatcher.start({
      projectId,
      conversationId,
      turnId,
      call: { tool: "local_ls", params: { path: "." } },
      timeoutMs: 30_000,
    });
    const frame = await cli.next("call");
    expect(frame.call).toMatchObject({ callId: next.callId });

    cli.close();
    await cli.closed();
  });
});

describe("given a folder the developer stops sharing", () => {
  /** @scenario "Ctrl-C disconnects at once, not when a heartbeat expires" */
  it("clears the folder at once and fails the call in flight", async () => {
    const key = await approvedSessionKey(podA);
    const { cli } = await shareFolder(podA, key);
    const call = await podA.runtime.dispatcher.start({
      projectId,
      conversationId,
      turnId,
      call: { tool: "local_bash", params: { command: "pnpm test" } },
      timeoutMs: 60_000,
    });
    await cli.next("call");

    cli.send({ type: "deregister" });
    await cli.closed();

    await expect
      .poll(() => presenceState(podA, conversationId), {
        timeout: 5_000,
      })
      .toBe("langy_local_workspace_offline");
    const answer = await podA.runtime.dispatcher.poll({
      callId: call.callId,
      holdMs: 2_000,
    });
    expect(answer).toMatchObject({
      outcome: "polled",
      answer: { state: "done", ok: false, error: { code: "cancelled" } },
    });
    expect(events.some((event) => event.name === "local_workspace_disconnected")).toBe(true);
  });

  /** @scenario "The chat says the folder is gone" */
  /** @scenario "A disconnected folder is asked for again" */
  it("writes the disconnect into the transcript, and starts no turn for it", async () => {
    const key = await approvedSessionKey(podA);
    const { cli } = await shareFolder(podA, key);
    await expect.poll(() => startedTurns.length, { timeout: 5_000 }).toBeGreaterThan(0);

    cli.send({ type: "deregister" });
    await cli.closed();

    await expect.poll(() => recordedMessages.length, { timeout: 5_000 }).toBeGreaterThan(0);
    expect(startedTurns.at(-1)?.text).toContain("Local folder connected");
    // The folder NAME, the way the connect line says it. The whole path made
    // the two lines beside each other read as two different folders.
    expect(recordedMessages.at(-1)?.text).toBe(
      "Local folder disconnected: acme-app on rogerio-mbp",
    );
    expect(recordedMessages.at(-1)?.text).not.toContain("/Users/");
    // The connect starts a turn; the disconnect is news, not a question, so it
    // is recorded as a notice and starts nothing.
    expect(recordedMessages.at(-1)?.role).toBe("system");
    expect(startedTurns).toHaveLength(1);
  });
});

describe("given a network that blocks WebSockets", () => {
  /** @scenario "A local call travels to the CLI and its result comes back" */
  it("carries the same register, call and result over the long-poll routes", async () => {
    const key = await approvedSessionKey(podA);
    const { actor: _actor, ...credential } = await podA.longPoll.verifySessionKey({
      token: key,
      projectId,
      instanceToken: null,
    });
    const registered = await podA.longPoll.register({
      credential,
      frame: {
        protocol: LOCAL_CONTROL_PROTOCOL_VERSION,
        type: "register",
        cli: { name: "langwatch", version: "1.0.0" },
        instance: {
          id: `lci_${nanoid(6)}`,
          hostname: "rogerio-mbp",
          username: "dev",
          pid: 4242,
          startedAt: new Date().toISOString(),
          inFlightCallIds: [],
        },
        workspace: workspaceInfo(),
      },
    });

    expect(registered.frame.type).toBe("registered");
    const token = registered.instanceToken;

    const call = await podB.runtime.dispatcher.start({
      projectId,
      conversationId,
      turnId,
      call: { tool: "local_ls", params: { path: "." } },
      timeoutMs: 30_000,
    });
    const polled = await podA.longPoll.poll({ instanceToken: token });
    expect(polled.frames[0]).toMatchObject({
      type: "call",
      call: { callId: call.callId },
    });

    await podA.longPoll.frames({
      instanceToken: token,
      frames: [
        {
          protocol: LOCAL_CONTROL_PROTOCOL_VERSION,
          type: "result",
          callId: call.callId,
          ok: true,
          text: "package.json",
        },
      ],
    });
    const answer = await podB.runtime.dispatcher.poll({
      callId: call.callId,
      holdMs: 5_000,
    });
    expect(answer).toMatchObject({ outcome: "polled", answer: { state: "done", ok: true } });

    await podA.longPoll.retire(token, "cli_exit");
    await expect(podA.longPoll.poll({ instanceToken: token })).rejects.toMatchObject({
      code: "langy_local_record_not_found",
    });
  });
});

describe("given a command line that reconnects while a command still runs", () => {
  describe("when its register frame names the call as still in flight", () => {
    /** @scenario "A call the command line is still running is not handed over again" */
    it("does not hand the call over a second time", async () => {
      const key = await approvedSessionKey(podA);
      const first = await shareFolder(podA, key);
      const call = await podA.runtime.dispatcher.start({
        projectId,
        conversationId,
        turnId,
        call: {
          tool: "local_bash",
          params: { command: "pnpm prisma migrate deploy" },
        },
        timeoutMs: 60_000,
      });
      await first.cli.next("call");
      first.cli.close();
      await first.cli.closed();

      // The socket dropped with the migration still running on the machine.
      const second = await shareFolder(podA, key, {
        inFlightCallIds: [call.callId],
        instanceId: first.cli.instanceId,
      });

      expect(await noFrame(second.cli, "call")).toBe(true);

      // And the result it finally sends is taken, once.
      second.cli.send({
        type: "result",
        callId: call.callId,
        ok: true,
        text: "4 migrations applied",
      });
      await expect
        .poll(async () => stateOf(await podA.runtime.dispatcher.getCall(call.callId)), {
          timeout: 5_000,
        })
        .toBe("done");

      // A second copy of the same result changes nothing and raises nothing.
      second.cli.send({
        type: "result",
        callId: call.callId,
        ok: false,
        text: "sent again after the reconnect",
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await podA.runtime.dispatcher.getCall(call.callId)).toMatchObject({
        kind: "hit",
        call: { state: "done", ok: true, text: "4 migrations applied" },
      });

      second.cli.close();
      await second.cli.closed();
    });
  });
});

describe("given a folder replaced by a newer one", () => {
  describe("when the newer folder is the one the panel shows", () => {
    /** @scenario "A folder replaced by a newer one stops receiving work" */
    it("retires the replaced connection, and refuses the results it sends", async () => {
      const key = await approvedSessionKey(podA);
      const old = await shareFolder(podA, key, { instanceId: "lci_old" });
      // Another machine shares a folder with the same conversation, on the
      // other pod, so the two connections hold two subscriptions.
      const fresh = await shareFolder(podB, key, { instanceId: "lci_new" });

      // The replaced connection is told what happened and closed, rather than
      // left subscribed to the conversation it no longer holds.
      const told = await old.cli.next("disconnect");
      expect(told.reason).toBe("Another folder is now shared with this conversation.");
      await old.cli.closed();

      const call = await podA.runtime.dispatcher.start({
        projectId,
        conversationId,
        turnId,
        call: {
          tool: "local_write",
          params: { path: "app.py", content: "x = 1" },
        },
        timeoutMs: 60_000,
      });
      const delivered = await fresh.cli.next("call");
      expect(delivered.call).toMatchObject({ callId: call.callId });

      // And the replaced generation cannot answer the newest folder's call,
      // whichever pod its frame reaches.
      await podA.core.result(
        {
          instanceId: "lci_old",
          conversationId,
          projectId,
          userId,
          requestId: `lcr_${ns}`,
          apiKeyId: "key_old",
          workspaceName: "acme-app",
          hostname: "rogerio-mbp",
          connectedAt: Date.now(),
          workspace: workspaceInfo(),
        },
        {
          type: "result",
          protocol: LOCAL_CONTROL_PROTOCOL_VERSION,
          callId: call.callId,
          ok: true,
          text: "written on the machine that was replaced",
        },
      );
      expect(stateOf(await podA.runtime.dispatcher.getCall(call.callId))).not.toBe("done");

      // The folder the panel shows still answers it.
      fresh.cli.send({
        type: "result",
        callId: call.callId,
        ok: true,
        text: "written",
      });
      await expect
        .poll(async () => stateOf(await podA.runtime.dispatcher.getCall(call.callId)), {
          timeout: 5_000,
        })
        .toBe("done");

      fresh.cli.close();
      await fresh.cli.closed();
    });
  });
});
