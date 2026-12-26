import {
  AgentRegisterRefusedError,
  PING_INTERVAL_MS,
  PONG_WAIT_MS,
  PRESENCE_REFRESH_MS,
  PROTOCOL_VERSION,
  type PlatformFrame,
  type InstanceNudge,
  type AgentConnection,
  type AgentConnectAdmission,
  type AgentConnectCaller,
} from "@langwatch/agent-contract";
import { createLogger } from "@langwatch/observability";

import type { Unsubscribe } from "../channels/connected-agent-relay.channel.ts";
import { readSdkFrame, UNREADABLE_RESULT_MESSAGE } from "../rules/connected-agent-frame.rules.ts";
import type { AgentSessionService, SessionInfo } from "./connected-agent-session.service.ts";

const logger = createLogger("langwatch:connected-agents:gateway");

/** Close code for a service restart: the SDK reconnects at once. */
const SERVICE_RESTART_CLOSE_CODE = 1012;

/** Close code for a refused connection: the SDK prints and backs off. */
const POLICY_VIOLATION_CLOSE_CODE = 1008;

interface ConnectedAgentConnectionOptions {
  session: AgentSessionService;
  pingIntervalMs?: number;
  pongWaitMs?: number;
}

/** One connected process, after its register frame was accepted. */
interface Session {
  socket: AgentConnection;
  info: SessionInfo;
  /** Why its caller is let in no longer, or null while they are. */
  findRefusal: () => Promise<Error | null>;
  unsubscribe: Unsubscribe | null;
  /** Calls the socket is working on; used to fail them on close. */
  activeCallIds: Set<string>;
  isAlive: boolean;
  /** Pongs seen so far, so each ping can tell whether its own was answered. */
  pongs: number;
  refresh: NodeJS.Timeout | null;
  ping: NodeJS.Timeout | null;
}

export class ConnectedAgentConnectionService {
  readonly #core: AgentSessionService;
  readonly #pingIntervalMs: number;
  readonly #pongWaitMs: number;
  readonly #sessions = new Set<Session>();

  static create(options: ConnectedAgentConnectionOptions): ConnectedAgentConnectionService {
    return new ConnectedAgentConnectionService(options);
  }

  private constructor(options: ConnectedAgentConnectionOptions) {
    this.#core = options.session;
    this.#pingIntervalMs = options.pingIntervalMs ?? PING_INTERVAL_MS;
    this.#pongWaitMs = options.pongWaitMs ?? PONG_WAIT_MS;
  }

  /** How many processes hold a socket on this pod. */
  get sessionCount(): number {
    return this.#sessions.size;
  }

  /**
   * Answers what the door decided, then waits for the register frame. Every
   * refusal is one `refused` frame followed by a close.
   */
  accept(ws: AgentConnection, admission: AgentConnectAdmission): void {
    const findReplicaRefusal = this.#core.findReplicaRefusal();
    if (findReplicaRefusal) {
      this.#refuse(ws, findReplicaRefusal);
      return;
    }
    if ("refused" in admission) {
      this.#refuse(ws, admission.refused);
      return;
    }

    // The door answered before the socket opened, so this listener is attached before any frame.
    const { admitted, findRefusal } = admission;
    const release = ws.onMessage((raw) => {
      release();
      void this.#register({ ws, resolved: admitted.caller, findRefusal, raw });
    });
  }

  /** Handles the register frame: rows, presence, subscriptions, reply. */
  async #register({
    ws,
    resolved,
    findRefusal,
    raw,
  }: {
    ws: AgentConnection;
    resolved: AgentConnectCaller;
    findRefusal: Session["findRefusal"];
    raw: string;
  }): Promise<void> {
    const read = readSdkFrame(raw);
    if (read.kind !== "frame" || read.frame.type !== "register") {
      this.#refuse(
        ws,
        new AgentRegisterRefusedError({
          reason: "protocol_invalid",
          message: `The first frame must be a register frame with protocol ${PROTOCOL_VERSION}.`,
        }),
      );
      return;
    }
    const frame = read.frame;

    let info: SessionInfo;
    let registered: PlatformFrame;
    try {
      ({ session: info, registered } = await this.#core.registerInstance({
        frame,
        resolved,
        heartbeatIntervalMs: this.#pingIntervalMs,
      }));
    } catch (error) {
      this.#refuse(ws, error);
      return;
    }

    const session: Session = {
      socket: ws,
      info,
      findRefusal,
      unsubscribe: null,
      activeCallIds: new Set(frame.instance.inFlightCallIds),
      isAlive: true,
      pongs: 0,
      refresh: null,
      ping: null,
    };
    this.#sessions.add(session);
    try {
      session.unsubscribe = await this.#core.runtime.relay.listenToInstance({
        projectId: info.projectId,
        instanceId: info.instanceId,
        onNudge: (nudge) =>
          void this.#onInstanceNudge(session, nudge).catch((error: unknown) => {
            logger.warn({ error, instanceId: info.instanceId }, "instance nudge failed");
          }),
      });
    } catch (error) {
      await this.#onClose(session).catch((cleanupError: unknown) => {
        logger.warn(
          { error: cleanupError, instanceId: info.instanceId },
          "registration cleanup failed",
        );
      });
      this.#refuse(ws, error);
      return;
    }

    this.#listen(session);

    // The socket may have gone while the registration was still running, with
    // no close listener on it yet. Retire the session rather than leave its
    // presence refreshing for a peer that is not there.
    if (!ws.open) {
      await this.#onClose(session);
      return;
    }

    this.#send(ws, registered);

    // Calls written for this instance while it was away.
    await this.#deliverPending(session).catch((error: unknown) => {
      logger.warn({ error, instanceId: info.instanceId }, "pending call delivery failed");
      ws.close(1011, "pending call delivery failed");
    });
  }

  #listen(session: Session): void {
    const { socket: ws, info } = session;
    ws.onMessage((data) => {
      void this.#onFrame(session, data).catch((error: unknown) => {
        logger.warn({ error, instanceId: info.instanceId }, "frame refused");
      });
    });
    ws.onPong(() => {
      session.isAlive = true;
      session.pongs += 1;
    });
    ws.onClose(
      () =>
        void this.#onClose(session).catch((error: unknown) => {
          logger.warn({ error, instanceId: info.instanceId }, "session cleanup failed");
        }),
    );
    ws.onError((error) => {
      logger.warn({ error, instanceId: info.instanceId }, "socket error");
    });
    this.#startClocks(session);
  }

  /** Sends every call still pending for this instance. */
  async #deliverPending(session: Session): Promise<void> {
    const callIds = await this.#core.runtime.state.findPendingCallIds({
      projectId: session.info.projectId,
      instanceId: session.info.instanceId,
      from: this.#core.now(),
    });
    for (const callId of callIds) {
      if (session.activeCallIds.has(callId)) continue;
      await this.#deliverCall(session, callId);
    }
  }

  /** The caller behind the socket has lost its access: say so, close it and retire its instance. */
  async #endAccess(session: Session, refusal: Error): Promise<void> {
    this.#refuse(session.socket, refusal);
    await this.#onClose(session);
  }

  /** Reads one envelope and sends it, if it is for an agent of this socket. */
  async #deliverCall(session: Session, callId: string): Promise<void> {
    const refusal = await session.findRefusal();
    if (refusal) {
      // First, so the dispatcher places the call elsewhere instead of failing it as disconnected.
      try {
        await this.#core.undeliver(session.info, callId);
      } finally {
        await this.#endAccess(session, refusal);
      }
      return;
    }
    const stored = await this.#core.findCallForSession(session.info, callId);
    if (!stored) return;
    // The call counts as in flight only once the frame is written. A socket
    // that went away between the nudge and the write never carried it, so the
    // dispatcher is told to place the call again rather than to give up.
    const sent = this.#send(session.socket, this.#core.callFrame(stored));
    if (!sent) {
      await this.#core.undeliver(session.info, callId);
      return;
    }
    session.activeCallIds.add(callId);
  }

  async #onInstanceNudge(session: Session, nudge: InstanceNudge): Promise<void> {
    if ("call" in nudge) {
      await this.#deliverCall(session, nudge.call);
      return;
    }
    const refusal = await session.findRefusal();
    if (refusal) {
      await this.#endAccess(session, refusal);
      return;
    }
    session.activeCallIds.delete(nudge.cancel);
    this.#send(session.socket, {
      type: "cancel",
      protocol: PROTOCOL_VERSION,
      callId: nudge.cancel,
    });
  }

  async #onFrame(session: Session, raw: string): Promise<void> {
    const read = readSdkFrame(raw);
    if (read.kind === "dropped") return;
    if (read.kind === "unreadable_result") {
      await this.#failUnreadableResult(session, read);
      return;
    }
    const { frame } = read;
    switch (frame.type) {
      case "ack":
        await this.#core.ack(session.info, frame.callId);
        return;
      case "result":
        session.activeCallIds.delete(frame.callId);
        await this.#core.result(session.info, frame);
        return;
      case "deregister":
        session.socket.close(1000, "deregister");
        return;
      case "register":
        // A second register on an open socket is ignored; the SDK reconnects
        // with a fresh socket to change what it serves.
        return;
    }
  }

  /**
   * The instance has answered and will not answer again, so the call it holds
   * fails now rather than at its deadline. A call it does not hold is dropped.
   */
  async #failUnreadableResult(
    session: Session,
    { callId, issue }: { callId: string; issue: string },
  ): Promise<void> {
    if (!session.activeCallIds.has(callId)) return;
    session.activeCallIds.delete(callId);
    logger.warn(
      { instanceId: session.info.instanceId, callId, issue },
      "result frame fails the schema, failing the call",
    );
    await this.#core.result(session.info, {
      type: "result",
      protocol: PROTOCOL_VERSION,
      callId,
      error: { code: "agent_call_failed", message: `${UNREADABLE_RESULT_MESSAGE}: ${issue}` },
    });
  }

  /** Presence refresh on the SDK's pongs, and the ping that asks for them. */
  #startClocks(session: Session): void {
    session.ping = setInterval(() => {
      // Each ping carries its own deadline, so a pong that lands inside the
      // wait keeps the socket even when the next ping already went out, and
      // an earlier deadline can never retire a socket that has answered since.
      const pongsBefore = session.pongs;
      session.isAlive = false;
      session.socket.ping();
      setTimeout(() => {
        if (session.pongs !== pongsBefore) return;
        if (!session.socket.open) return;
        logger.warn(
          { instanceId: session.info.instanceId },
          "no pong inside the wait, closing the socket",
        );
        session.socket.terminate();
      }, this.#pongWaitMs).unref();
    }, this.#pingIntervalMs);
    session.ping.unref();

    session.refresh = setInterval(() => {
      if (!session.isAlive) return;
      void this.#refreshPresence(session).catch((error: unknown) => {
        logger.warn({ error, instanceId: session.info.instanceId }, "presence refresh failed");
      });
    }, PRESENCE_REFRESH_MS);
    session.refresh.unref();
  }

  /** An idle socket is asked here, so it too is closed once its access has ended. */
  async #refreshPresence(session: Session): Promise<void> {
    const refusal = await session.findRefusal();
    if (refusal) {
      await this.#endAccess(session, refusal);
      return;
    }
    // It may have closed during the check, and its presence is retired by then.
    if (this.#sessions.has(session)) await this.#core.refreshPresence(session.info);
  }

  /** The socket is gone: retire presence, fail its calls, tell every pod. */
  async #onClose(session: Session): Promise<void> {
    if (!this.#sessions.has(session)) return;
    this.#sessions.delete(session);
    if (session.ping) clearInterval(session.ping);
    if (session.refresh) clearInterval(session.refresh);
    try {
      await session.unsubscribe?.();
    } finally {
      await this.#core.retire(session.info, session.activeCallIds);
    }
  }

  #refuse(ws: AgentConnection, error: unknown): void {
    const { frame, refused } = this.#core.refusal(error);
    this.#send(ws, frame);
    ws.close(POLICY_VIOLATION_CLOSE_CODE, String(refused.meta.reason));
  }

  /** Writes one frame. False when the frame did not leave this process. */
  #send(ws: AgentConnection, frame: PlatformFrame): boolean {
    if (!ws.open) return false;
    try {
      return ws.send(JSON.stringify(frame));
    } catch (error) {
      logger.warn({ error, type: frame.type }, "socket write failed");
      return false;
    }
  }

  /** Closes every socket with 1012 so the SDKs reconnect at once. */
  async close(): Promise<void> {
    for (const session of this.#sessions) {
      session.socket.close(SERVICE_RESTART_CLOSE_CODE, "service restart");
      await this.#onClose(session);
    }
  }
}
