/**
 * What a private ClickHouse route's connections cost and how they fail, through the routed client
 * and a proxy that adds a round trip and can silently drop packets (ADR-114). A script, not a
 * suite: `node --experimental-transform-types <this file>` on Node 24; BENCH_* knobs below.
 */
import { execFileSync, fork, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import tls from "node:tls";
import { fileURLToPath } from "node:url";

import { createClient } from "@clickhouse/client";

import { buildClickHouse } from "../clickhouse-member.ts";

const env = (name: string, fallback: number): number => {
  const raw = process.env[name];
  return raw === undefined || raw === "" ? fallback : Number(raw);
};

const SHARED_URL = process.env.BENCH_SHARED_CH_URL ?? "http://127.0.0.1:18123";
/** The private server itself; the routed client only ever reaches it through the proxy. */
const PRIVATE_URL = process.env.BENCH_PRIVATE_CH_URL ?? "http://127.0.0.1:18124";
const RTT_MS = env("BENCH_RTT_MS", 30);
const USE_TLS = process.env.BENCH_TLS !== "0";
const STATEMENTS = env("BENCH_N", 500);
const CONCURRENCY = env("BENCH_CONCURRENCY", 20);
const BATCH_ROWS = env("BENCH_BATCH_ROWS", 100);
/** Zero keeps the product's own request timeout. */
const REQUEST_TIMEOUT_MS = env("BENCH_REQUEST_TIMEOUT_MS", 0);
const PHASES = (process.env.BENCH_PHASES ?? "healthy,broken").split(",");
const LABEL = process.env.BENCH_LABEL ?? "this checkout";

const TABLE = "bench_private_keep_alive";
const PRIVATE_ORGANIZATION = "acmeorg";
const PRIVATE_TENANT = "acme-project";
const SHARED_TENANT = "shared-project";

/** `pass` relays; `forget` silently drops every open connection; `blackhole` drops new ones too. */
type ProxyMode = "pass" | "forget" | "blackhole";
type ProxySetup = { target: string; halfRttMs: number; key?: string; cert?: string };
type ProxyReply = { port: number; accepted: number };

// ---------------------------------------------------------------------------------------------
// The proxy, in a process of its own so the client's event loop never delays a relayed packet.
// ---------------------------------------------------------------------------------------------

type Flow = { client: net.Socket; upstream: net.Socket; dropped: boolean };

const wait = (at: number): number => Math.max(0, at - performance.now());

/** Relays one direction, each chunk half a round trip late, in order; a dropped flow nothing. */
function relay({
  from,
  to,
  flow,
  halfRttMs,
  notBefore,
}: {
  from: net.Socket;
  to: net.Socket;
  flow: Flow;
  halfRttMs: number;
  notBefore: number;
}): void {
  const queue: { at: number; chunk: Buffer | null }[] = [];
  let timer: NodeJS.Timeout | undefined;
  const drain = (): void => {
    timer = undefined;
    while (queue[0] !== undefined && queue[0].at <= performance.now()) {
      const { chunk } = queue.shift()!;
      if (flow.dropped || to.destroyed) continue;
      if (chunk === null) to.end();
      else to.write(chunk);
    }
    if (queue[0] !== undefined) timer = setTimeout(drain, wait(queue[0].at));
  };
  const push = (chunk: Buffer | null): void => {
    if (flow.dropped) return;
    queue.push({ at: Math.max(performance.now(), notBefore) + halfRttMs, chunk });
    timer ??= setTimeout(drain, wait(queue[0]!.at));
  };
  from.on("data", (chunk: Buffer) => push(chunk));
  from.on("end", () => push(null));
  from.on("error", () => undefined);
}

/** TLS ends here, behind the delay, so the handshake's round trips cross the slow link too. */
function listenTls({
  setup,
  target,
}: {
  setup: ProxySetup;
  target: URL;
}): Promise<number | undefined> {
  if (setup.key === undefined || setup.cert === undefined) return Promise.resolve(undefined);
  const server = tls.createServer({ key: setup.key, cert: setup.cert }, (socket) => {
    const upstream = net.connect(Number(target.port), target.hostname);
    // Nagle here would hold a reused connection's second write for the peer's delayed ACK.
    socket.setNoDelay(true);
    upstream.setNoDelay(true);
    socket.pipe(upstream).pipe(socket);
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port));
  });
}

async function runProxy(): Promise<void> {
  const setup = JSON.parse(process.env.BENCH_PROXY_SETUP ?? "{}") as ProxySetup;
  const target = new URL(setup.target);
  const tlsPort = await listenTls({ setup, target });
  const flows = new Set<Flow>();
  let mode: ProxyMode = "pass";
  let accepted = 0;

  const server = net.createServer({ allowHalfOpen: true }, (client) => {
    accepted++;
    const upstream = net.connect({
      port: tlsPort ?? Number(target.port),
      host: tlsPort === undefined ? target.hostname : "127.0.0.1",
      allowHalfOpen: true,
    });
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    const flow: Flow = { client, upstream, dropped: mode === "blackhole" };
    flows.add(flow);
    // Loopback connects at once: the first bytes wait the round trip a real SYN/SYN-ACK costs.
    const connectedAt = performance.now() + 2 * setup.halfRttMs;
    relay({ from: client, to: upstream, flow, halfRttMs: setup.halfRttMs, notBefore: connectedAt });
    relay({ from: upstream, to: client, flow, halfRttMs: setup.halfRttMs, notBefore: 0 });
    client.on("close", () => {
      flows.delete(flow);
      upstream.destroy();
    });
    // A dropped flow's client is never told its server went away: no FIN, no RST.
    upstream.on("close", () => {
      if (!flow.dropped) setTimeout(() => client.destroy(), 2 * setup.halfRttMs);
    });
  });

  process.on("disconnect", () => process.exit(0));
  process.on("message", (next: ProxyMode | "stats") => {
    if (next !== "stats") mode = next;
    if (next === "forget" || next === "blackhole") for (const flow of flows) flow.dropped = true;
    process.send?.({ port: (server.address() as net.AddressInfo).port, accepted });
  });
  server.listen(0, "127.0.0.1", () => {
    process.send?.({ port: (server.address() as net.AddressInfo).port, accepted });
  });
}

// ---------------------------------------------------------------------------------------------
// The bench.
// ---------------------------------------------------------------------------------------------

class Proxy {
  private readonly child: ChildProcess;
  readonly port: number;

  private constructor({ child, port }: { child: ChildProcess; port: number }) {
    this.child = child;
    this.port = port;
  }

  static async start(setup: ProxySetup): Promise<Proxy> {
    const child = fork(fileURLToPath(import.meta.url), ["proxy"], {
      env: { ...process.env, BENCH_PROXY_SETUP: JSON.stringify(setup) },
    });
    const { port } = await Proxy.reply(child);
    return new Proxy({ child, port });
  }

  private static reply(child: ChildProcess): Promise<ProxyReply> {
    return new Promise((resolve) => child.once("message", (reply) => resolve(reply as ProxyReply)));
  }

  /** Sets the mode (or only asks) and answers the connections the proxy has accepted so far. */
  async tell(message: ProxyMode | "stats"): Promise<number> {
    const reply = Proxy.reply(this.child);
    this.child.send(message);
    return (await reply).accepted;
  }

  stop(): void {
    this.child.kill();
  }
}

/** A throwaway certificate for `localhost`, trusted by this process only. */
function selfSignedCertificate(): { key: string; cert: string } {
  const directory = mkdtempSync(path.join(tmpdir(), "bench-keep-alive-"));
  const key = path.join(directory, "key.pem");
  const cert = path.join(directory, "cert.pem");
  execFileSync(
    "openssl",
    `req -x509 -newkey rsa:2048 -nodes -days 1 -keyout ${key} -out ${cert} -subj /CN=localhost -addext subjectAltName=DNS:localhost`.split(
      " ",
    ),
    { stdio: "ignore" },
  );
  return { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
}

/** TIME_WAIT sockets on the proxy's port: the client's own, and the ones its peer holds. */
function timeWaitSockets({ port }: { port: number }): { client: number; peer: number } | null {
  try {
    const filter = `( dport = :${port} or sport = :${port} )`;
    const lines = execFileSync("ss", ["-Htan", "state", "time-wait", filter], { encoding: "utf8" })
      .split("\n")
      .filter((line) => line.trim() !== "");
    const client = lines.filter((line) => line.trim().endsWith(`:${port}`)).length;
    return { client, peer: lines.length - client };
  } catch {
    return null;
  }
}

const percentile = ({ sorted, share }: { sorted: readonly number[]; share: number }): number =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? Number.NaN;

const round = (value: number): number => Math.round(value * 10) / 10;

type Outcome = { ms: number; error?: string };

async function timed(statement: () => Promise<unknown>): Promise<Outcome> {
  const started = performance.now();
  try {
    await statement();
    return { ms: performance.now() - started };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    const message = error instanceof Error ? error.message : "error";
    const name = typeof code === "string" ? code : message;
    return { ms: performance.now() - started, error: name.slice(0, 80) };
  }
}

/** Runs `count` statements, `width` at a time, and returns each one's outcome. */
async function run({
  count,
  width,
  statement,
}: {
  count: number;
  width: number;
  statement: () => Promise<unknown>;
}): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next++ < count) outcomes.push(await timed(statement));
  };
  await Promise.all(Array.from({ length: Math.min(width, count) }, worker));
  return outcomes;
}

function summary({ outcomes, elapsedMs }: { outcomes: readonly Outcome[]; elapsedMs: number }) {
  const sorted = outcomes.map(({ ms }) => ms).toSorted((a, b) => a - b);
  const errors: Record<string, number> = {};
  for (const { error } of outcomes)
    if (error !== undefined) errors[error] = (errors[error] ?? 0) + 1;
  return {
    statements: outcomes.length,
    failed: outcomes.filter(({ error }) => error !== undefined).length,
    p50Ms: round(percentile({ sorted, share: 0.5 })),
    p95Ms: round(percentile({ sorted, share: 0.95 })),
    minMs: round(sorted[0] ?? Number.NaN),
    maxMs: round(sorted.at(-1) ?? Number.NaN),
    perSecond: round((outcomes.length / elapsedMs) * 1000),
    ...(Object.keys(errors).length === 0 ? {} : { errors }),
  };
}

/** The private server's URL as the routed client reaches it: the proxy's address, the rest kept. */
function throughProxy({ port }: { port: number }): string {
  const url = new URL(PRIVATE_URL);
  url.protocol = USE_TLS ? "https:" : "http:";
  url.hostname = "localhost";
  url.port = String(port);
  return url.toString();
}

async function main(): Promise<void> {
  const certificate = USE_TLS ? selfSignedCertificate() : undefined;
  if (certificate !== undefined) {
    tls.setDefaultCACertificates([...tls.getCACertificates("default"), certificate.cert]);
  }
  const proxy = await Proxy.start({ target: PRIVATE_URL, halfRttMs: RTT_MS / 2, ...certificate });
  try {
    await measure({ proxy });
  } finally {
    proxy.stop();
  }
}

async function measure({ proxy }: { proxy: Proxy }): Promise<void> {
  const routedPrivateUrl = throughProxy({ port: proxy.port });

  for (const url of [SHARED_URL, PRIVATE_URL]) {
    const admin = createClient({ url });
    await admin.command({
      query: `CREATE TABLE IF NOT EXISTS ${TABLE} (TenantId String, Id String, Value UInt32)
              ENGINE = MergeTree ORDER BY (TenantId, Id)`,
    });
    await admin.close();
  }

  const clickhouse = buildClickHouse({
    config: {
      url: SHARED_URL,
      privateRoutes: [{ organizationId: PRIVATE_ORGANIZATION, url: routedPrivateUrl }],
      ...(REQUEST_TIMEOUT_MS > 0 ? { requestTimeoutMs: REQUEST_TIMEOUT_MS } : {}),
    },
    directory: {
      organizationForTenant: async (tenantId) =>
        tenantId === PRIVATE_TENANT ? PRIVATE_ORGANIZATION : "__platform__",
    },
  });
  const read = ({ tenantId, seconds = 0 }: { tenantId: string; seconds?: number }) =>
    clickhouse.value.query({
      tenantId,
      table: TABLE,
      sql: `SELECT count() AS rows, sleep(${seconds}) AS slept FROM ${TABLE}
            WHERE TenantId = {tenantId:String}`,
      params: { tenantId },
    });
  let batch = 0;
  const insert = ({ tenantId }: { tenantId: string }) => {
    const id = batch++;
    return clickhouse.value.insert({
      tenantId,
      table: TABLE,
      rows: Array.from({ length: BATCH_ROWS }, (_, row) => ({
        TenantId: tenantId,
        Id: `${id}:${row}`,
        Value: row,
      })),
    });
  };
  const privateRead = () => read({ tenantId: PRIVATE_TENANT });
  const privateInsert = () => insert({ tenantId: PRIVATE_TENANT });

  const report: Record<string, unknown> = {
    label: LABEL,
    rttMs: RTT_MS,
    tls: USE_TLS,
    statements: STATEMENTS,
    concurrency: CONCURRENCY,
    batchRows: BATCH_ROWS,
  };
  const note = (line: string) => process.stderr.write(`${line}\n`);

  /** One measured step: its latencies, and the connections the proxy accepted for it. */
  const step = async ({
    name,
    count,
    width,
    statement,
  }: {
    name: string;
    count: number;
    width: number;
    statement: () => Promise<unknown>;
  }) => {
    const acceptedBefore = await proxy.tell("stats");
    const started = performance.now();
    const outcomes = await run({ count, width, statement });
    const result = {
      ...summary({ outcomes, elapsedMs: performance.now() - started }),
      connectionsOpened: (await proxy.tell("stats")) - acceptedBefore,
    };
    note(`${name}: ${JSON.stringify(result)}`);
    return result;
  };

  if (PHASES.includes("healthy")) {
    await run({ count: CONCURRENCY, width: CONCURRENCY, statement: privateRead });
    let peak = { client: 0, peer: 0 };
    const sampler = setInterval(() => {
      const now = timeWaitSockets({ port: proxy.port });
      if (now === null) return;
      peak = { client: Math.max(peak.client, now.client), peer: Math.max(peak.peer, now.peer) };
    }, 250);
    report.healthy = {
      readSequential: await step({
        name: "healthy read, sequential",
        count: STATEMENTS,
        width: 1,
        statement: privateRead,
      }),
      insertSequential: await step({
        name: "healthy insert, sequential",
        count: STATEMENTS,
        width: 1,
        statement: privateInsert,
      }),
      readConcurrent: await step({
        name: "healthy read, concurrent",
        count: STATEMENTS,
        width: CONCURRENCY,
        statement: privateRead,
      }),
      insertConcurrent: await step({
        name: "healthy insert, concurrent",
        count: STATEMENTS,
        width: CONCURRENCY,
        statement: privateInsert,
      }),
      timeWaitPeak: timeWaitSockets({ port: proxy.port }) === null ? null : peak,
    };
    clearInterval(sampler);
    note(`healthy TIME_WAIT peak: ${JSON.stringify(peak)}`);
  }

  if (PHASES.includes("broken")) {
    const warm = () => run({ count: CONCURRENCY, width: CONCURRENCY, statement: privateRead });
    const burst = (name: string) =>
      step({ name, count: CONCURRENCY, width: CONCURRENCY, statement: privateRead });
    const broken: Record<string, unknown> = {};

    // The gateway forgets connections that sat idle past the client's idle TTL; new ones pass.
    await warm();
    await sleep(3_000);
    await proxy.tell("forget");
    await proxy.tell("pass");
    broken.forgottenAfterLongIdle = await burst("forgotten after 3 s idle");

    // The same, but the connections were used 200 ms ago: within any idle TTL.
    await warm();
    await sleep(200);
    await proxy.tell("forget");
    await proxy.tell("pass");
    broken.forgottenAfterShortIdle = await burst("forgotten after 200 ms idle");
    broken.readsRightAfter = await burst("the reads right after");

    // The connection is dropped under a statement in flight; the next statement follows it.
    await warm();
    const busy = timed(() => read({ tenantId: PRIVATE_TENANT, seconds: 2 }));
    await sleep(500);
    await proxy.tell("forget");
    await proxy.tell("pass");
    const dropped = await busy;
    broken.droppedWhileBusy = { ms: round(dropped.ms), error: dropped.error ?? null };
    note(`dropped while busy: ${JSON.stringify(broken.droppedWhileBusy)}`);
    broken.readAfterBusyDrop = await burst("the reads after the busy drop");

    // The whole store is unreachable: every packet dropped, new connections included.
    await warm();
    await proxy.tell("blackhole");
    const acceptedBefore = await proxy.tell("stats");
    let hanging = true;
    const sharedOutcomes: Outcome[] = [];
    const sharedStarted = performance.now();
    const shared = (async () => {
      while (hanging) sharedOutcomes.push(await timed(() => read({ tenantId: SHARED_TENANT })));
    })();
    const privateStarted = performance.now();
    const [reads, inserts] = await Promise.all([
      run({ count: CONCURRENCY, width: CONCURRENCY, statement: privateRead }),
      run({ count: 1, width: 1, statement: privateInsert }),
    ]);
    const privateElapsed = performance.now() - privateStarted;
    hanging = false;
    await shared;
    broken.blackholed = {
      connectionsOpened: (await proxy.tell("stats")) - acceptedBefore,
      privateReads: summary({ outcomes: reads, elapsedMs: privateElapsed }),
      privateInsert: summary({ outcomes: inserts, elapsedMs: privateElapsed }),
      sharedReadsMeanwhile: summary({
        outcomes: sharedOutcomes,
        elapsedMs: performance.now() - sharedStarted,
      }),
    };
    note(`blackholed: ${JSON.stringify(broken.blackholed)}`);
    await proxy.tell("pass");
    report.broken = broken;
  }

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  await clickhouse.close?.();
}

await (process.argv[2] === "proxy" ? runProxy() : main());
