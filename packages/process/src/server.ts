import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import process from "node:process";
import type { Duplex } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import {
  answerClientError,
  isLoggedClientError,
  redactedRequestHead,
  REFUSED_BEFORE_ROUTING,
} from "./lifecycle/client-error.ts";
import { DOOR_PEER_HEADER_ROOM, DoorPeer } from "./lifecycle/door-peer.ts";
import { GracefulShutdown } from "./lifecycle/graceful-shutdown.ts";
import { drainHttpServer } from "./lifecycle/http-drain.ts";
import {
  HEARTBEAT_INTERVAL_MS,
  LIVENESS_PATH,
  PUBLIC_LISTENER_TIMEOUTS,
  READINESS_PATH,
  startHeartbeat,
  startLivenessThread,
  type Heartbeat,
  type LivenessThread,
  type UpgradeConsole,
} from "./lifecycle/liveness-thread.ts";
import { NOT_HANDLED_DRAINING, NOT_HANDLED_HEADER } from "./lifecycle/not-handled.ts";
import {
  holdRequestBody,
  listenerRequestTimeoutMs,
  REQUEST_BODY_TIMEOUT_MS,
  type LongRequestBody,
} from "./lifecycle/request-body-deadline.ts";
import {
  HANDLER_UNWIND_MS,
  handlerBarrierMs,
  HTTP_CLOSE_PHASE_MS,
  HTTP_DRAIN_GRACE_MS,
  httpClosePhaseMs,
  httpDrainGraceMs,
} from "./lifecycle/shutdown-deadline.ts";
import { ResourceScope } from "./resource-scope.ts";

/** A parse failure as Node reports it on `clientError`. */
type ClientError = Error & { code?: string; rawPacket?: Buffer };

/** What this package needs of a logger, so it depends on no logging implementation. */
export interface ServerLogger {
  info: (obj: object, msg: string) => void;
  /** Absent, a warn line prints at info (the upgrade console's token line, CONSOLE-FOLLOWUPS). */
  warn?: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
  /** The level the process-ending lines go out at (the "Fatal Errors" alert); absent, error. */
  fatal?: (obj: object, msg: string) => void;
}

export type ServerOptions = Readonly<{
  /** Names the process in shutdown and fatal lines. */
  name: string;
  logger: ServerLogger;
  /** The watchdog ceiling for the whole teardown. Absent, there is no watchdog. */
  shutdownDeadlineMs?: number;
  /**
   * Whether this server owns SIGTERM/SIGINT and the fatal handlers. An embedded
   * server shares a process with another and must not race it to the exit.
   */
  ownsProcess?: boolean;
  exit?: (code: number) => never;
  /**
   * The built-in health door's port. Absent binds an ephemeral port, so the
   * door is on for every process regardless of whether it configured one.
   */
  healthPort?: number;
  /** Routes whose body may outlast the short bound; every other body is held to it (#9666). */
  longRequestBodies?: readonly LongRequestBody[];
  /** The short bound, Node's 300s unless a test shortens it. */
  requestBodyTimeoutMs?: number;
  /** Configured queue drain timeout; derives the application drain grace and phase ceiling. */
  queueDrainMs?: number;
}>;

/**
 * A route a component contributes to the server's own built-in health door,
 * rather than a listener of its own. `/healthz` is reserved; everything else
 * is dispatched to the route whose `path` matches exactly.
 */
export type HealthRoute = Readonly<{
  path: string;
  handle: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;
}>;

/** The one router every upgrade on the door is handed to; closed before the door itself. */
export type UpgradeDoor = Readonly<{
  upgrade: (request: IncomingMessage, socket: Duplex, head: Buffer) => void;
  close: () => Promise<void>;
}>;

/** Whatever `.with()` accepts: a lifecycle component, a door route, or its upgrade router. */
export type ServerContribution = ServerComponent | HealthRoute | UpgradeDoor;

function isHealthRoute(contribution: ServerContribution): contribution is HealthRoute {
  return "path" in contribution && "handle" in contribution;
}

function isUpgradeDoor(contribution: ServerContribution): contribution is UpgradeDoor {
  return "upgrade" in contribution;
}

/**
 * One thing the server hosts. Components start in the order they were hosted
 * and stop in the reverse, because each is built on the one before it.
 */
export type ServerComponent = Readonly<{
  name: string;
  start?: () => void | Promise<void>;
  stop: () => void | Promise<void>;
  /**
   * Marks the component that drains live work rather than releasing handles.
   * A drain that outruns its budget is still running, so a terminating server
   * leaves it to process teardown instead of severing it.
   */
  drain?: boolean;
  /** Called in place of `stop` after a stuck drain; see `ShutdownPhase.runAfterStuckDrain`. */
  stopAfterStuckDrain?: () => void | Promise<void>;
  timeoutMs?: number;
  /**
   * Resolves when what this component opened answers; `/readyz` waits on every one.
   * Spec: specs/server/process-readiness.feature.
   */
  ready?: () => Promise<void>;
  /** Called once in-flight requests drained, before any component stops; must not throw or wait. */
  stopping?: () => void;
}>;

/** Owns process signals, listeners and teardown order. */
export class Server {
  static create(options: ServerOptions): Server {
    const exit = options.exit ?? (process.exit.bind(process) as (code: number) => never);
    const server = new Server({
      name: options.name,
      logger: options.logger,
      shutdownDeadlineMs: options.shutdownDeadlineMs,
      exit,
      // An embedded server's process stays up, so a timed-out drain must still release the door.
      terminating: options.ownsProcess !== false,
    });
    server.longRequestBodies = options.longRequestBodies ?? [];
    server.requestBodyTimeoutMs = options.requestBodyTimeoutMs ?? REQUEST_BODY_TIMEOUT_MS;
    server.httpClosePhaseMs = httpClosePhaseMs(options.queueDrainMs);
    server.httpDrainGraceMs = httpDrainGraceMs(options.queueDrainMs);
    server.handlerBarrierMs = handlerBarrierMs({
      deadlineMs: options.shutdownDeadlineMs,
      queueDrainMs: options.queueDrainMs,
    });
    // Hosted first, so it stops LAST: the health door outlives every drain
    // phase, and a probe during shutdown still sees the process as alive.
    server.health = server.createHealthComponent(options.healthPort);
    server.with(server.health);
    if (options.ownsProcess !== false) {
      server.disposeFatal = installFatalHandlers({
        service: options.name,
        logger: options.logger,
        exit,
      });
      server.disposeSignals = server.graceful.installSignalHandlers();
    }
    return server;
  }

  /** Everything the process opened, closed as one after the components stop. */
  readonly resources = new ResourceScope();
  /** The one teardown. `withGraceful` threads this into transports and eventing. */
  readonly graceful: GracefulShutdown;

  private readonly components: ServerComponent[] = [];
  private readonly healthRoutes = new Map<string, HealthRoute>();
  /** The ONE handler the application composed. Absent until `serve`. */
  private served: ApplicationHandler | undefined;
  private applicationExpected = false;
  private healthListener: http.Server | undefined;
  private longRequestBodies: readonly LongRequestBody[] = [];
  private requestBodyTimeoutMs = REQUEST_BODY_TIMEOUT_MS;
  private httpClosePhaseMs = HTTP_CLOSE_PHASE_MS;
  private httpDrainGraceMs = HTTP_DRAIN_GRACE_MS;
  private handlerBarrierMs = 0;
  /** Set by `run`: a process with no HTTP surface answers liveness off its main loop. */
  private livenessOffLoop = false;
  private livenessThread: LivenessThread | undefined;
  /** Lets a request behind the liveness thread keep the address of whoever sent it. */
  private readonly doorPeer = DoorPeer.create();
  private health: ServerComponent | undefined;
  private healthOpening: Promise<void> | undefined;
  private heartbeat: Heartbeat | undefined;
  private upgrades: UpgradeDoor | undefined;
  private draining = false;
  /** Application responses not yet closed; shutdown waits on them before anything stops. */
  private readonly inFlight = new Set<ServerResponse>();
  /** Event streams: they end only when closed, so the drain closes them rather than waits. */
  private readonly streams = new Set<ServerResponse>();
  /** Application handlers not yet settled: one may still run after its response closed. */
  private readonly handlers = new Set<Promise<unknown>>();
  private onIdle: (() => void) | undefined;
  /** 1 once every component started and answered ready; shared with the liveness thread. */
  private readonly readiness = new Int32Array(new SharedArrayBuffer(4));
  private started = false;
  private readinessCheck: Promise<boolean> | undefined;
  private disposeFatal: (() => void) | undefined;
  private disposeSignals: (() => void) | undefined;
  private listening: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private sealed = false;

  readonly name: string;
  private readonly logger: ServerLogger;

  protected constructor({
    name,
    logger,
    shutdownDeadlineMs,
    exit,
    terminating,
  }: {
    name: string;
    logger: ServerLogger;
    shutdownDeadlineMs: number | undefined;
    exit: (code: number) => never;
    terminating: boolean;
  }) {
    this.name = name;
    this.logger = logger;
    this.graceful = GracefulShutdown.create({
      logger,
      ...(shutdownDeadlineMs === undefined ? {} : { deadlineMs: shutdownDeadlineMs }),
      exit,
      terminating,
    });
  }

  /**
   * The one word for mounting something on this server: a lifecycle
   * component, or a route on the built-in health door. Packages own the
   * vocabulary — this only tells the two contribution shapes apart.
   */
  with(contribution: ServerContribution): this {
    if (isHealthRoute(contribution)) {
      this.healthRoutes.set(contribution.path, contribution);
      return this;
    }
    if (isUpgradeDoor(contribution)) {
      if (this.upgrades) throw new Error(`${this.name} already has an upgrade router.`);
      this.upgrades = contribution;
      return this;
    }
    if (this.sealed) {
      throw new Error(`${this.name} cannot host "${contribution.name}" after it has started.`);
    }
    this.components.push(contribution);
    return this;
  }

  /** The health door's bound address, once started. `null` before or after. */
  get healthAddress(): AddressInfo | string | null {
    if (this.healthListener === undefined) return null;
    return this.livenessThread?.address ?? this.healthListener.address();
  }

  /** An application will be served: until then a product request is told to retry, not 404. */
  expectApplication(): void {
    this.applicationExpected = true;
  }

  /**
   * Opens the health door ahead of `listen`, off the main loop, so liveness answers while a
   * slow boot stage (the voice tunnel mint) is still running. `listen` finds it open.
   * Spec: specs/server/worker-liveness-probe.feature.
   */
  openLiveness(): Promise<void> {
    this.livenessOffLoop = true;
    return this.openHealth();
  }

  /**
   * Shows a failed first install's console in front of every route but the probes; true on Retry,
   * false with no thread to show it. Spec: upgrade-holding-page.feature
   */
  async consoleForUpgrade(upgradeConsole: UpgradeConsole): Promise<boolean> {
    const passThrough = [...this.healthRoutes.keys()];
    return (await this.livenessThread?.holdConsole({ ...upgradeConsole, passThrough })) ?? false;
  }

  /** Takes the upgrade console down once the ledger is current. */
  async liftUpgradeConsole(): Promise<void> {
    await this.livenessThread?.liftConsole();
  }

  /** Node's own answer to a body that outlived its route's bound: a 408, then the socket closes. */
  private cutSlowBody({
    request,
    response,
    allowedMs,
  }: {
    request: IncomingMessage;
    response: ServerResponse;
    allowedMs: number;
  }): void {
    const path = (request.url ?? "").split("?")[0];
    const fields = { path, timeoutMs: allowedMs, door: "main" };
    if (this.logger.warn)
      this.logger.warn(fields, "request body took longer than its route allows");
    else this.logger.info(fields, "request body took longer than its route allows");
    if (response.headersSent) request.socket.destroy();
    else answerClientError({ code: "ERR_HTTP_REQUEST_TIMEOUT", socket: request.socket });
  }

  /** Node's own answer to a request it could not parse, with one line saying what it was. */
  private refuseUnparsed(error: ClientError, socket: Duplex): void {
    if (isLoggedClientError(error.code)) {
      const fields = {
        code: error.code,
        head: redactedRequestHead(error.rawPacket?.toString("latin1") ?? ""),
        door: "main",
      };
      if (this.logger.warn) this.logger.warn(fields, REFUSED_BEFORE_ROUTING);
      else this.logger.info(fields, REFUSED_BEFORE_ROUTING);
    }
    answerClientError({ code: error.code, socket });
  }

  private openHealth(): Promise<void> {
    this.healthOpening ??= Promise.resolve(this.health?.start?.());
    return this.healthOpening;
  }

  private createHealthComponent(port: number | undefined): ServerComponent {
    return {
      name: `${this.name} health`,
      start: async () => {
        const maxHeaderSize = http.maxHeaderSize + DOOR_PEER_HEADER_ROOM;
        const listener = http.createServer({ maxHeaderSize }, (request, response) => {
          this.doorPeer.restore(request);
          this.handleHealthRequest(request, response);
        });
        listener.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
          this.doorPeer.restore(request);
          this.handleUpgrade(request, socket, head);
        });
        listener.on("clientError", (error: ClientError, socket: Duplex) =>
          this.refuseUnparsed(error, socket),
        );
        // The liveness thread's public listener takes the same timeouts (#9666).
        Object.assign(listener, PUBLIC_LISTENER_TIMEOUTS, {
          requestTimeout: listenerRequestTimeoutMs(this.longRequestBodies),
        });
        if (this.livenessOffLoop) {
          this.livenessThread = await this.startOffLoop(listener, port ?? 0);
        }
        if (this.livenessThread === undefined) await bindHttpServer(listener, port ?? 0);
        this.healthListener = listener;
      },
      stop: async () => {
        const active = this.healthListener;
        const thread = this.livenessThread;
        this.healthListener = undefined;
        this.livenessThread = undefined;
        if (active === undefined) return;
        // The application already drained (drainApplication); only probes and idle sockets remain.
        await Promise.all([
          thread?.close({ graceMs: HTTP_DRAIN_GRACE_MS }),
          drainHttpServer({ server: active, graceMs: HTTP_DRAIN_GRACE_MS, logger: this.logger }),
        ]);
        this.heartbeat?.stop();
        this.heartbeat = undefined;
      },
      // Outwaits its own drain grace, so the runner never abandons it before the reap.
      timeoutMs: HTTP_CLOSE_PHASE_MS,
    };
  }

  /**
   * Binds `listener` on loopback behind a thread that owns the public port, so a saturated
   * loop still answers its probe. A thread that cannot start leaves the door on the loop.
   * Spec: specs/server/worker-liveness-probe.feature.
   */
  private async startOffLoop(
    listener: http.Server,
    port: number,
  ): Promise<LivenessThread | undefined> {
    await listenOnce(listener, 0, "127.0.0.1");
    const loopback = listener.address() as AddressInfo;
    const heartbeat = startHeartbeat({ intervalMs: HEARTBEAT_INTERVAL_MS });
    try {
      const thread = await startLivenessThread({
        port,
        heartbeat: heartbeat.buffer,
        readiness: this.readiness.buffer as SharedArrayBuffer,
        proxyPort: loopback.port,
        logger: this.logger,
        requestTimeoutMs: listener.requestTimeout,
        peerSecret: this.doorPeer.secret,
      });
      this.heartbeat = heartbeat;
      return thread;
    } catch (error) {
      heartbeat.stop();
      this.logger.error(
        { error },
        `${this.name}: liveness thread failed to start, serving on the loop`,
      );
      await new Promise<void>((resolve) => listener.close(() => resolve()));
      return undefined;
    }
  }

  private handleHealthRequest(request: IncomingMessage, response: ServerResponse): void {
    holdRequestBody({
      request,
      longBodies: this.longRequestBodies,
      timeoutMs: this.requestBodyTimeoutMs,
      onExpired: (allowedMs) => this.cutSlowBody({ request, response, allowedMs }),
    });
    if (request.url === LIVENESS_PATH) {
      response.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
      return;
    }
    if (request.url === READINESS_PATH) {
      void this.answer("readiness", () => this.answerReadiness(response), response);
      return;
    }

    const route = request.url === undefined ? undefined : this.healthRoutes.get(request.url);
    if (route !== undefined) {
      void this.answer(route.path, () => route.handle(request, response), response);
      return;
    }

    // A draining process still answers its probes — that is why the health
    // door stops last — but it takes no new work, and says so by name. It
    // closes the connection too: a proxy reuses a pooled one for up to a
    // minute and would keep sending work here until it did.
    if (this.draining) {
      response
        .writeHead(503, {
          "Content-Type": "text/plain",
          "Retry-After": "5",
          Connection: "close",
          [NOT_HANDLED_HEADER]: NOT_HANDLED_DRAINING,
        })
        .end(`${this.name} is shutting down`);
      return;
    }

    const application = this.served;
    if (application === undefined) {
      if (response.headersSent) return;
      if (this.applicationExpected) {
        response
          .writeHead(503, {
            "Content-Type": "text/plain",
            "Retry-After": "5",
            [NOT_HANDLED_HEADER]: "starting",
          })
          .end(`${this.name} is starting`);
        return;
      }
      response.writeHead(404).end();
      return;
    }

    const kind = this.track(request, response);
    const handling = this.answer(
      "application",
      () => this.whenStarted(application, request, response),
      response,
    );
    // An event stream is closed, not waited on, so its handler does not hold the drain either.
    if (kind === "request") this.holdUntilSettled(handling);
  }

  /** A closed response is not a finished handler: the drain waits on both. */
  private holdUntilSettled(handling: Promise<unknown>): void {
    this.handlers.add(handling);
    void handling.finally(() => {
      this.handlers.delete(handling);
      this.notifyIfIdle();
    });
  }

  private notifyIfIdle(): void {
    if (this.inFlight.size === 0 && this.handlers.size === 0) this.onIdle?.();
  }

  private track(request: IncomingMessage, response: ServerResponse): "stream" | "request" {
    if (request.headers.accept?.includes("text/event-stream")) {
      this.streams.add(response);
      response.once("close", () => this.streams.delete(response));
      return "stream";
    }
    this.inFlight.add(response);
    response.once("close", () => {
      this.inFlight.delete(response);
      this.notifyIfIdle();
    });
    return "request";
  }

  private whenIdle(): Promise<void> {
    if (this.inFlight.size === 0 && this.handlers.size === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.onIdle = resolve;
    });
  }

  /**
   * Lets the application's in-flight requests and upgrade sessions finish while every store they
   * call into is still open; a request still running after the grace is cut, so none outlives
   * the stores. The listener stays up for the probes. Spec: specs/setup/server-health-door.feature
   */
  private async drainApplication(): Promise<void> {
    const upgrades = this.upgrades;
    const sessions = upgrades?.close().catch((error: unknown) => {
      this.logger.error({ error }, `${this.name}: upgrade session teardown failed during shutdown`);
    });
    // An event stream never finishes on its own; its client reconnects to a pod still serving.
    for (const stream of this.streams) stream.destroy();
    const graceExpired = delay(this.httpDrainGraceMs, false as const, { ref: false });
    const drained = await Promise.race([this.whenIdle().then(() => true as const), graceExpired]);
    if (!drained) {
      this.logger.info(
        {
          graceMs: this.httpDrainGraceMs,
          requests: this.inFlight.size,
          handlers: this.handlers.size,
        },
        `${this.name}: requests outlived the drain grace, cutting them before the stores close`,
      );
      // A cut response aborts its handler's request signal; the stores stay open while it unwinds.
      for (const response of this.inFlight) response.destroy();
      await this.whenHandlersSettle();
    }
    await sessions;
  }

  private async whenAllHandlersSettled(): Promise<void> {
    if (this.handlers.size === 0 || this.handlerBarrierMs === 0) return;
    const outcome = await Promise.race([
      Promise.allSettled(this.handlers).then(() => "settled" as const),
      delay(this.handlerBarrierMs, "timed_out" as const, { ref: false }),
    ]);
    if (outcome === "timed_out") {
      const fields = { barrierMs: this.handlerBarrierMs, handlers: this.handlers.size };
      const line = `${this.name}: tracked handlers outlived the shutdown barrier, proceeding`;
      if (this.logger.warn) this.logger.warn(fields, line);
      else this.logger.info(fields, line);
    }
  }

  private async whenHandlersSettle(): Promise<void> {
    if (this.handlers.size === 0) return;
    const settled = Promise.allSettled(this.handlers).then(() => true as const);
    const unwindExpired = delay(HANDLER_UNWIND_MS, false as const, { ref: false });
    if (await Promise.race([settled, unwindExpired])) return;
    const fields = { unwindMs: HANDLER_UNWIND_MS, handlers: this.handlers.size };
    const line = `${this.name}: handlers still running after their requests were cut; the stores close under them`;
    if (this.logger.warn) this.logger.warn(fields, line);
    else this.logger.info(fields, line);
  }

  /**
   * A request that arrives while the components still start waits for them, so no handler runs
   * before the runtime it calls into (API-UP); a start that failed answers 503.
   */
  private async whenStarted(
    application: ApplicationHandler,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    if (!this.started) {
      const started = await this.listening?.then(
        () => true,
        () => false,
      );
      if (started === false) {
        response.writeHead(503, { "Content-Type": "text/plain" }).end(`${this.name} did not start`);
        return;
      }
    }
    await application(request, response);
  }

  private async answerReadiness(response: ServerResponse): Promise<void> {
    const ready = await this.checkReadiness();
    response
      .writeHead(ready ? 200 : 503, { "Content-Type": "text/plain" })
      .end(ready ? "ready" : `${this.name} is not ready`);
  }

  /** Latches once passed; one check in flight however many probes ask. */
  private checkReadiness(): Promise<boolean> {
    if (this.draining || !this.started) return Promise.resolve(false);
    if (Atomics.load(this.readiness, 0) === 1) return Promise.resolve(true);
    this.readinessCheck ??= Promise.all(
      this.components.map((component) => component.ready?.() ?? Promise.resolve()),
    )
      .then(
        () => {
          if (this.draining) return false;
          Atomics.store(this.readiness, 0, 1);
          this.logger.info({}, `${this.name} is ready`);
          return true;
        },
        (error: unknown) => {
          this.logger.info({ error }, `${this.name} is not ready: a component did not answer`);
          return false;
        },
      )
      .finally(() => {
        this.readinessCheck = undefined;
      });
    return this.readinessCheck;
  }

  /** A draining door takes no new work and is no longer ready, on and off the loop. */
  private refuseNewWork(): void {
    this.draining = true;
    Atomics.store(this.readiness, 0, 0);
  }

  private handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const upgrades = this.upgrades;
    if (this.draining || upgrades === undefined) {
      const status = this.draining ? "503 Service Unavailable" : "404 Not Found";
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
      return;
    }

    try {
      upgrades.upgrade(request, socket, head);
    } catch (error) {
      this.logger.error({ error, handler: "upgrade" }, `${this.name}: upgrade handler failed`);
      socket.destroy();
    }
  }

  /**
   * One contribution's turn at the request. A failure is the door's to report
   * and to answer for, so a handler that throws cannot leave a socket open.
   */
  private async answer(
    name: string,
    run: () => void | boolean | Promise<void | boolean>,
    response: ServerResponse,
  ): Promise<boolean> {
    try {
      return (await run()) !== false;
    } catch (error) {
      this.logger.error({ error, handler: name }, `${this.name}: door handler failed`);
      if (!response.headersSent) response.writeHead(500).end();
      return true;
    }
  }

  /** Hosts the composed application behind health routes on the same listener. */
  serve(application: ServedApplication): Promise<void> {
    this.with(hostedRuntime({ name: `${application.name} runtime`, runtime: application }));
    if (!isApplicationHandler(application.handler)) {
      throw new Error(
        `"${application.name}" was served without composing a handler. An application whose ` +
          `chain exposes nothing has nothing for this server to answer requests with.`,
      );
    }
    this.served = application.handler;

    return this.listen();
  }

  /**
   * The same binding for a process with no HTTP surface of its own: the
   * application's background work is hosted drain-first, so it finishes what
   * it took before anything it calls into is closed under it.
   */
  run(application: ServedApplication): Promise<void> {
    this.livenessOffLoop = true;
    this.with(
      hostedRuntime({ name: `${application.name} runtime`, runtime: application, drain: true }),
    );

    return this.listen();
  }

  /**
   * Starts every hosted component in order and registers the teardown in
   * reverse. Idempotent: a second call returns the first one's promise.
   */
  listen(): Promise<void> {
    this.listening ??= this.startComponents();
    return this.listening;
  }

  private async startComponents(): Promise<void> {
    this.sealed = true;
    const started: ServerComponent[] = [];
    try {
      for (const component of this.components) {
        await (component === this.health ? this.openHealth() : component.start?.());
        started.push(component);
      }
    } catch (error) {
      // Only what actually started is torn down; a component that threw during
      // start never took ownership of anything to release.
      await this.stopStarted(started);
      await this.resources.close();
      throw error;
    }

    // Before every teardown phase, so a signal makes the door refuse new work
    // by name while the graph behind it is still whole.
    this.graceful.phase({ name: `${this.name} door`, run: () => this.refuseNewWork() });
    // The health door stops last, but the requests it carried for the application must finish
    // before any component closes what they call into (the stores): drained here, first.
    this.graceful.phase({
      name: `${this.name} application requests`,
      run: () => this.drainApplication(),
      timeoutMs: this.httpClosePhaseMs,
    });
    // A handler that outlived its cut still calls peers: none closes before it settles.
    this.graceful.phase({
      name: `${this.name} handler barrier`,
      run: () => this.whenAllHandlersSettled(),
      timeoutMs: this.handlerBarrierMs + HANDLER_UNWIND_MS,
    });
    // After the drain, so a store that stops reconnecting does so once no request still needs it.
    this.graceful.phase({
      name: `${this.name} shutdown begins`,
      run: () => {
        for (const component of this.components) component.stopping?.();
      },
    });
    for (const component of [...this.components].reverse()) {
      this.graceful.phase({
        name: component.name,
        run: () => component.stop(),
        ...(component.drain === true ? { drainPhase: true } : {}),
        ...(component.stopAfterStuckDrain === undefined
          ? {}
          : { runAfterStuckDrain: () => component.stopAfterStuckDrain?.() }),
        ...(component.timeoutMs === undefined ? {} : { timeoutMs: component.timeoutMs }),
      });
    }
    this.graceful.phase({ name: `${this.name} resources`, run: () => this.resources.close() });
    this.started = true;
  }

  /**
   * A server whose `listen` never came has no phases, yet a component with no `start` (the
   * telemetry the preamble set up) and an opened door are live already: release them.
   */
  private async closeUnlistened(): Promise<void> {
    if (this.listening !== undefined) return;
    await this.stopStarted(
      this.components.filter((component) => component !== this.health && !component.start),
    );
    await this.resources.close();
    if (this.healthOpening !== undefined) {
      await this.healthOpening.catch(() => void 0);
      await this.health?.stop();
    }
  }

  private async stopStarted(started: readonly ServerComponent[]): Promise<void> {
    for (const component of [...started].reverse()) {
      try {
        await component.stop();
      } catch (error) {
        this.logger.error({ error, component: component.name }, "component failed to stop");
      }
    }
  }

  /** Runs the teardown once, whoever asked. Signals call the same path. */
  close(): Promise<void> {
    this.refuseNewWork();
    this.closing ??= Promise.resolve()
      .then(() => this.graceful.run())
      .then(() => this.closeUnlistened())
      .finally(() => {
        this.disposeSignals?.();
        this.disposeFatal?.();
      });
    return this.closing;
  }
}

/** The one thing a served application answers requests with. */
export type ApplicationHandler = (
  request: IncomingMessage,
  response: ServerResponse,
) => void | Promise<void>;

/**
 * A booted application, as the server that hosts it reads one. Transports are
 * erased here on purpose: this package knows no protocol, and what turned a
 * declaration into something that answers a request was decided elsewhere.
 */
export type ServedApplication = Readonly<{
  name: string;
  start: () => void | Promise<void>;
  stop: () => void | Promise<void>;
  /** Composed by the chain's own `expose`, once every declaration mounted. */
  handler?: unknown;
}>;

function isApplicationHandler(handler: unknown): handler is ApplicationHandler {
  return typeof handler === "function";
}

/**
 * The two events that end a Node process, reported through the logger the
 * process already built rather than a raw stderr line with no trace context.
 */
function installFatalHandlers(options: {
  service: string;
  logger: ServerLogger;
  exit: (code: number) => never;
}): () => void {
  const report = (event: string, error: unknown): void => {
    try {
      // At fatal: the alert on a process that died matches that level, not error.
      const fatal = options.logger.fatal ?? options.logger.error;
      fatal.call(options.logger, { error, event }, `${options.service}: ${event}`);
    } catch {
      process.stderr.write(
        `${JSON.stringify({ level: "fatal", service: options.service, msg: event })}\n`,
      );
    }
  };
  const uncaughtException = (error: unknown) => {
    report("uncaught exception", error);
    options.exit(1);
  };
  const unhandledRejection = (reason: unknown) => {
    report("unhandled rejection", reason);
    options.exit(1);
  };
  process.on("uncaughtException", uncaughtException);
  process.on("unhandledRejection", unhandledRejection);
  return () => {
    process.off("uncaughtException", uncaughtException);
    process.off("unhandledRejection", unhandledRejection);
  };
}

/**
 * How long a successor waits for its predecessor's socket. A restart is a
 * handover: the outgoing process drains in-flight work before it lets go.
 */
const BIND_HANDOVER_MS = 10_000;
const BIND_RETRY_MS = 250;

function isAddressInUse(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "EADDRINUSE";
}

/** One bind attempt that leaves no listener behind, so a retried bind never accumulates them. */
function listenOnce(listener: http.Server, port: number, host?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      listener.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      listener.off("error", onError);
      resolve();
    };
    listener.once("error", onError);
    listener.once("listening", onListening);
    if (host === undefined) listener.listen(port);
    else listener.listen(port, host);
  });
}

/**
 * Two different failures share `EADDRINUSE`: another program owns the port,
 * and our predecessor has not let go yet — only the first is worth dying for.
 * Spec: specs/setup/boot-sequence.feature
 */
export async function bindHttpServer(
  listener: http.Server,
  port: number,
  handoverMs: number = BIND_HANDOVER_MS,
): Promise<void> {
  // Monotonic: a deadline must not move when the wall clock does.
  const deadline = performance.now() + handoverMs;
  for (;;) {
    try {
      await listenOnce(listener, port);
      return;
    } catch (error) {
      if (!isAddressInUse(error) || performance.now() >= deadline) throw error;
      await new Promise((resume) => setTimeout(resume, BIND_RETRY_MS));
    }
  }
}

type Runtime = Readonly<{ start(): Promise<void> | void; stop(): Promise<void> | void }>;

/**
 * The booted application, spoken as a component: the chain stays fluent and
 * no call site hand-rolls a `{ name, start, stop }` object.
 */
export function hostedRuntime({
  name,
  runtime,
  drain,
}: Readonly<{ name: string; runtime: Runtime; drain?: boolean }>): ServerComponent {
  return {
    name,
    start: () => runtime.start(),
    stop: () => runtime.stop(),
    ...(drain === true ? { drain: true } : {}),
  };
}
