import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { nowInstant } from "@langwatch/time";

import { clickhouseLogLevel, DEFAULT_LOG_LEVEL } from "../shared/log-level.ts";
import type { RuntimeContext } from "../shared/runtime-contract.ts";
import type { EventBus } from "./event-bus.ts";
import { httpGetCheck, pollUntilHealthy } from "./health.ts";
import { servicePaths } from "./paths.ts";
import { supervise, type SupervisedHandle } from "./spawn.ts";

const DB_NAME = "langwatch";

export async function startClickhouse(
  ctx: RuntimeContext,
  bus: EventBus,
): Promise<SupervisedHandle> {
  bus.emit({ type: "starting", service: "clickhouse" });
  const start = nowInstant().epochMilliseconds;

  const resolvedPath = ctx.predeps.clickhouse?.resolvedPath;
  if (!resolvedPath) throw new Error("clickhouse predep not resolved — run install first");
  const sp = servicePaths(ctx.paths);
  const configFile = join(sp.clickhouseConfigDir, "config.xml");

  // Always regenerate — ctx.ports/paths can shift between runs
  // (auto-port-shift, LANGWATCH_HOME override). Skipping when the file
  // exists baked in the FIRST run's ports, crashing later runs with a
  // stale-port bind (exit 210, NETWORK_ERROR).
  writeClickhouseConfig(configFile, ctx);

  const handle = supervise({
    spec: {
      name: "clickhouse",
      command: resolvedPath,
      args: ["server", "--config-file", configFile],
      env: process.env,
    },
    paths: sp,
    bus,
  });

  const ready = await pollUntilHealthy({
    handle,
    check: httpGetCheck(`http://127.0.0.1:${ctx.ports.clickhouseHttp}/ping`, {
      expectBodyContains: "Ok.",
    }),
    timeoutMs: 60_000,
    intervalMs: 500,
  });
  if (!ready.ok) {
    await handle.stop();
    const hint = diagnoseClickhouseFailure(ctx);
    throw new Error(`clickhouse did not become ready: ${ready.reason}${hint ? `\n${hint}` : ""}`);
  }

  await ensureDatabase(ctx);

  bus.emit({
    type: "healthy",
    service: "clickhouse",
    durationMs: nowInstant().epochMilliseconds - start,
  });
  return handle;
}

async function ensureDatabase(ctx: RuntimeContext): Promise<void> {
  const url =
    `http://127.0.0.1:${ctx.ports.clickhouseHttp}/?query=` +
    encodeURIComponent(`CREATE DATABASE IF NOT EXISTS ${DB_NAME}`);
  const res = await fetch(url, { method: "POST" });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`clickhouse CREATE DATABASE failed: HTTP ${res.status} ${body}`);
  }
}

function writeClickhouseConfig(path: string, ctx: RuntimeContext): void {
  const dataDir = ctx.paths.clickhouseData;
  const logsDir = ctx.paths.logs;
  const tmpDir = join(dataDir, "tmp");
  const userFiles = join(dataDir, "user_files");
  mkdirSync(ctx.paths.clickhouseData, { recursive: true });
  mkdirSync(tmpDir, { recursive: true });
  mkdirSync(userFiles, { recursive: true });
  mkdirSync(logsDir, { recursive: true });
  mkdirSync(path.replace(/\/[^/]+$/, ""), { recursive: true });
  writeFileSync(
    path,
    clickhouseConfigXml({
      dataDir,
      logsDir,
      httpPort: ctx.ports.clickhouseHttp,
      nativePort: ctx.ports.clickhouseNative,
      logLevel: clickhouseLogLevel(ctx.logLevel ?? DEFAULT_LOG_LEVEL),
    }),
  );
}

/**
 * The server's config. The default user creates LWQL's users, roles and named collection at
 * boot, so it needs access management, a writable access storage, named collection control and
 * the `custom_` settings LWQL tags each query with (spec:
 * specs/npx-installer/12-clickhouse-access.feature).
 */
export function clickhouseConfigXml({
  dataDir,
  logsDir,
  httpPort,
  nativePort,
  logLevel,
}: {
  dataDir: string;
  logsDir: string;
  httpPort: number;
  nativePort: number;
  logLevel: string;
}): string {
  const tmpDir = join(dataDir, "tmp");
  const userFiles = join(dataDir, "user_files");
  return `<?xml version="1.0"?>
<clickhouse>
  <listen_host>127.0.0.1</listen_host>
  <http_port>${httpPort}</http_port>
  <tcp_port>${nativePort}</tcp_port>
  <interserver_http_port>0</interserver_http_port>
  <path>${dataDir}/</path>
  <tmp_path>${tmpDir}/</tmp_path>
  <user_files_path>${userFiles}/</user_files_path>
  <access_control_path>${dataDir}/access/</access_control_path>
  <custom_settings_prefixes>custom_</custom_settings_prefixes>
  <logger>
    <level>${logLevel}</level>
    <log>${logsDir}/clickhouse-server.log</log>
    <errorlog>${logsDir}/clickhouse-server.err.log</errorlog>
    <size>50M</size>
    <count>3</count>
  </logger>
  <users>
    <default>
      <password></password>
      <networks><ip>::1</ip><ip>127.0.0.1</ip></networks>
      <profile>default</profile>
      <quota>default</quota>
      <access_management>1</access_management>
      <named_collection_control>1</named_collection_control>
      <show_named_collections>1</show_named_collections>
    </default>
  </users>
  <profiles>
    <default>
      <max_memory_usage>2000000000</max_memory_usage>
    </default>
  </profiles>
  <quotas><default/></quotas>
</clickhouse>
`;
}

// Diagnose ClickHouse failures. Surface port + pkill command for zombies.
function diagnoseClickhouseFailure(ctx: RuntimeContext): string | null {
  const errLog = join(ctx.paths.logs, "clickhouse-server.err.log");
  if (!existsSync(errLog)) return null;
  let tail: string;
  try {
    const buf = readFileSync(errLog, "utf8");
    tail = buf.slice(-4000); // last ~50 lines is plenty
  } catch {
    return null;
  }
  const portMatch = tail.match(/Listen \[127\.0\.0\.1\]:(\d+) failed: Address already in use/);
  if (portMatch) {
    const port = portMatch[1];
    return (
      `→ port :${port} is already bound by another process — likely a zombie clickhouse from a previous run.\n` +
      `  Investigate:  lsof -iTCP:${port} -sTCP:LISTEN\n` +
      `  Quick fix:    pkill -f langwatch/bin/clickhouse  # then re-run npx`
    );
  }
  if (/Permission denied/.test(tail)) {
    return `→ permission denied while opening files in ~/.langwatch/data/clickhouse — check directory ownership.`;
  }
  return null;
}
